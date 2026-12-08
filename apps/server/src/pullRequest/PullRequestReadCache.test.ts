import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { PullRequestOperationError } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import * as TestClock from "effect/testing/TestClock";
import * as PullRequestReadCache from "./PullRequestReadCache.ts";

const cacheLayer = (directory: string) =>
  PullRequestReadCache.make.pipe(Effect.provide(KeyValueStore.layerFileSystem(directory)));

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("PR filesystem cache", (it) => {
  it.effect("clears in-flight reads before a new service can reuse them", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-cache-" });
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const cache = yield* cacheLayer(directory);
      const read = yield* cache
        .get(
          "summary",
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as("old"),
          ),
          ["pr"],
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(started);
      const invalidate = yield* cache
        .invalidate("pr")
        .pipe(Effect.forkChild({ startImmediately: true }));
      // Another PR's invalidation does not wait on this read either.
      yield* cache.invalidate("other-pr");
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(read);
      yield* Fiber.join(invalidate);
      const restarted = yield* cacheLayer(directory);
      assert.strictEqual(yield* restarted.get("summary", Effect.succeed("new"), ["pr"]), "new");
    }),
  );

  it.effect("invalidates only the changed scope across restarts and coalesces its next reads", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-cache-" });
      let reads = 0;
      const lookup = Effect.sync(() => String(++reads));
      const cache = yield* cacheLayer(directory);
      yield* cache.get("first", lookup, ["project", "pr-1"]);
      yield* cache.get("second", lookup, ["project", "pr-2"]);
      yield* cache.get("third", lookup, ["other-project", "pr-3"]);
      yield* cache.invalidate("pr-1");
      const restarted = yield* cacheLayer(directory);
      const answers = yield* Effect.all(
        Array.from({ length: 10 }, () => restarted.get("first", lookup, ["project", "pr-1"])),
        { concurrency: 10 },
      );
      assert.deepStrictEqual(answers, Array(10).fill("4"));
      assert.strictEqual(yield* restarted.get("second", lookup, ["project", "pr-2"]), "2");
      yield* restarted.invalidate("project");
      const again = yield* cacheLayer(directory);
      assert.strictEqual(yield* again.get("second", lookup, ["project", "pr-2"]), "5");
      assert.strictEqual(yield* again.get("third", lookup, ["other-project", "pr-3"]), "3");
      assert.strictEqual(reads, 5);
      const files = (yield* fs.readDirectory(directory)).length;
      for (let index = 0; index < 3; index++) {
        yield* again.invalidate("pr-1");
        yield* again.get("first", lookup, ["project", "pr-1"]);
      }
      assert.strictEqual((yield* fs.readDirectory(directory)).length, files);
    }),
  );

  it.effect("does not persist failed GitHub reads", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-cache-" });
      const cache = yield* cacheLayer(directory);
      const error = new PullRequestOperationError({ operation: "summary", detail: "unavailable" });
      yield* cache.get("summary", Effect.fail(error)).pipe(Effect.flip);
      const restarted = yield* cacheLayer(directory);
      assert.strictEqual(yield* restarted.get("summary", Effect.succeed("recovered")), "recovered");
    }),
  );

  it.effect("invalidates without waiting for a read still in flight", () =>
    Effect.gen(function* () {
      const cache = yield* PullRequestReadCache.make;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const read = yield* cache
        .get(
          "summary",
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as("old"),
          ),
          ["pr"],
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(started);

      // The read's lookup only finishes after the invalidation, so waiting for it would deadlock.
      yield* cache.invalidate("pr");
      yield* Deferred.succeed(release, undefined);
      assert.strictEqual(yield* Fiber.join(read), "old");
      assert.strictEqual(yield* cache.get("summary", Effect.succeed("fresh"), ["pr"]), "fresh");
    }).pipe(Effect.provide(KeyValueStore.layerMemory)),
  );

  it.effect("does not cache a read that an invalidation overtook", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-cache-" });
      const cache = yield* cacheLayer(directory);
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const read = yield* cache
        .get(
          "summary",
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as("old"),
          ),
          ["pr"],
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* cache.invalidate("pr");
      // The old lookup finishes well after the invalidation...
      yield* TestClock.adjust("30 seconds");
      yield* Deferred.succeed(release, undefined);
      assert.strictEqual(yield* Fiber.join(read), "old");
      // ...and the invalidation's own revision has expired by now.
      yield* TestClock.adjust("31 seconds");

      assert.strictEqual(yield* cache.get("summary", Effect.succeed("fresh"), ["pr"]), "fresh");
      const restarted = yield* cacheLayer(directory);
      assert.strictEqual(yield* restarted.get("summary", Effect.succeed("fresh"), ["pr"]), "fresh");
    }),
  );

  it.effect("caches a read when only another scope was invalidated meanwhile", () =>
    Effect.gen(function* () {
      const cache = yield* PullRequestReadCache.make;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const read = yield* cache
        .get(
          "summary",
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as("first"),
          ),
          ["pr-a"],
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* cache.invalidate("pr-b");
      yield* Deferred.succeed(release, undefined);
      assert.strictEqual(yield* Fiber.join(read), "first");

      assert.strictEqual(yield* cache.get("summary", Effect.succeed("second"), ["pr-a"]), "first");
    }).pipe(Effect.provide(KeyValueStore.layerMemory)),
  );

  it.effect("does not cache a read that started while an invalidation was publishing", () =>
    Effect.gen(function* () {
      const backing = yield* KeyValueStore.KeyValueStore;
      const publishing = yield* Deferred.make<void>();
      const publish = yield* Deferred.make<void>();
      let pause = false;
      const cache = yield* PullRequestReadCache.make.pipe(
        Effect.provideService(KeyValueStore.KeyValueStore, {
          ...backing,
          set: (key, value) =>
            key === "revisions" && pause
              ? Deferred.succeed(publishing, undefined).pipe(
                  Effect.andThen(Deferred.await(publish)),
                  Effect.andThen(backing.set(key, value)),
                )
              : backing.set(key, value),
        }),
      );
      pause = true;
      const invalidation = yield* cache.invalidate("pr").pipe(Effect.forkChild);
      yield* Deferred.await(publishing);
      const release = yield* Deferred.make<void>();
      const read = yield* cache
        .get("summary", Deferred.await(release).pipe(Effect.as("old")), ["pr"])
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.succeed(publish, undefined);
      yield* Fiber.join(invalidation);
      yield* TestClock.adjust("30 seconds");
      yield* Deferred.succeed(release, undefined);
      assert.strictEqual(yield* Fiber.join(read), "old");
      yield* TestClock.adjust("31 seconds");

      assert.strictEqual(yield* cache.get("summary", Effect.succeed("fresh"), ["pr"]), "fresh");
    }).pipe(Effect.provide(KeyValueStore.layerMemory)),
  );

  it.effect("does not serve a stale entry written between a refresh's removal and reload", () =>
    Effect.gen(function* () {
      const backing = yield* KeyValueStore.KeyValueStore;
      const holdWrite = yield* Deferred.make<void>();
      const written = yield* Deferred.make<void>();
      let holding = false;
      let releaseOnRemove = false;
      const cache = yield* PullRequestReadCache.make.pipe(
        Effect.provideService(KeyValueStore.KeyValueStore, {
          ...backing,
          set: (key, value) =>
            key !== "revisions" && holding
              ? Effect.sync(() => {
                  holding = false;
                }).pipe(
                  Effect.andThen(Deferred.await(holdWrite)),
                  Effect.andThen(backing.set(key, value)),
                  Effect.andThen(Deferred.succeed(written, undefined)),
                )
              : backing.set(key, value),
          remove: (key) =>
            backing.remove(key).pipe(
              Effect.andThen(
                key !== "revisions" && releaseOnRemove
                  ? Effect.sync(() => {
                      releaseOnRemove = false;
                    }).pipe(
                      Effect.andThen(Deferred.succeed(holdWrite, undefined)),
                      Effect.andThen(Deferred.await(written)),
                    )
                  : Effect.void,
              ),
            ),
        }),
      );
      // Read A finishes its lookup under revision 1, but its store write is held back.
      yield* cache.invalidate("pr");
      holding = true;
      const stale = yield* cache
        .get("summary", Effect.succeed("stale"), ["pr"])
        .pipe(Effect.forkChild({ startImmediately: true }));
      // Read B stores its entry under revision 2.
      yield* cache.invalidate("pr");
      yield* cache.get("summary", Effect.succeed("newer"), ["pr"]);
      // Read C under revision 3 refreshes; A's held write lands between its removal and reload.
      yield* cache.invalidate("pr");
      releaseOnRemove = true;

      assert.strictEqual(yield* cache.get("summary", Effect.succeed("fresh"), ["pr"]), "fresh");
      assert.strictEqual(yield* Fiber.join(stale), "stale");
    }).pipe(Effect.provide(KeyValueStore.layerMemory)),
  );

  it.effect(
    "does not cache a read that started and finished while an invalidation was publishing",
    () =>
      Effect.gen(function* () {
        const backing = yield* KeyValueStore.KeyValueStore;
        const publishing = yield* Deferred.make<void>();
        const publish = yield* Deferred.make<void>();
        let pause = false;
        const cache = yield* PullRequestReadCache.make.pipe(
          Effect.provideService(KeyValueStore.KeyValueStore, {
            ...backing,
            set: (key, value) =>
              key === "revisions" && pause
                ? Deferred.succeed(publishing, undefined).pipe(
                    Effect.andThen(Deferred.await(publish)),
                    Effect.andThen(backing.set(key, value)),
                  )
                : backing.set(key, value),
          }),
        );
        pause = true;
        const invalidation = yield* cache.invalidate("pr").pipe(Effect.forkChild);
        yield* Deferred.await(publishing);
        yield* TestClock.adjust("30 seconds");
        assert.strictEqual(yield* cache.get("summary", Effect.succeed("old"), ["pr"]), "old");
        yield* Deferred.succeed(publish, undefined);
        yield* Fiber.join(invalidation);
        yield* TestClock.adjust("31 seconds");

        assert.strictEqual(yield* cache.get("summary", Effect.succeed("fresh"), ["pr"]), "fresh");
      }).pipe(Effect.provide(KeyValueStore.layerMemory)),
  );

  it.effect("does not let a read join a lookup that started before an invalidation", () =>
    Effect.gen(function* () {
      const cache = yield* PullRequestReadCache.make;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const old = yield* cache
        .get(
          "summary",
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as("old"),
          ),
          ["pr"],
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* cache.invalidate("pr");
      // The invalidation's revision expires while the old lookup is still pending.
      yield* TestClock.adjust("61 seconds");

      assert.strictEqual(yield* cache.get("summary", Effect.succeed("fresh"), ["pr"]), "fresh");
      yield* Deferred.succeed(release, undefined);
      assert.strictEqual(yield* Fiber.join(old), "old");
    }).pipe(Effect.provide(KeyValueStore.layerMemory)),
  );

  it.effect("cancels abandoned reads without blocking invalidation", () =>
    Effect.gen(function* () {
      const cache = yield* PullRequestReadCache.make;
      const started = yield* Deferred.make<void>();
      const read = yield* cache
        .get("summary", Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)), [
          "pr",
        ])
        .pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* Fiber.interrupt(read);
      yield* cache.invalidate("pr");
      assert.strictEqual(yield* cache.get("summary", Effect.succeed("fresh"), ["pr"]), "fresh");
    }).pipe(Effect.provide(KeyValueStore.layerMemory)),
  );
});
