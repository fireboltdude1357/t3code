const fs = require("node:fs");
const path = require("node:path");

const { withDangerousMod } = require("expo/config-plugins");

const MARKER = "# t3code: avoid umbrella modulemap collision for flattened SPM pods";
const MODULEMAP_FIX = `${MARKER}
    # React Native 0.88's SPMManager builds static spm_dependency pods (ClerkExpo and
    # posthog-react-native-plugin) into the shared PODS_CONFIGURATION_BUILD_DIR. Clang
    # rejects two umbrella headers in the same directory, so convert PostHog's generated
    # modulemap to a plain header module (its umbrella header exports only UIKit/version symbols).
    posthog_modulemap = File.join(
      installer.sandbox.target_support_files_root,
      "posthog-react-native-plugin",
      "posthog-react-native-plugin.modulemap"
    )
    if File.exist?(posthog_modulemap)
      content = File.read(posthog_modulemap)
      rewritten = content
        .gsub("umbrella header ", "header ")
        .gsub(/^\\s*module \\* \\{ export \\* \\}\\n?/, "")
      File.write(posthog_modulemap, rewritten) if rewritten != content
    end
`;

module.exports = function withIosPostHogSpmModulemap(config) {
  return withDangerousMod(config, [
    "ios",
    (nextConfig) => {
      const podfilePath = path.join(nextConfig.modRequest.platformProjectRoot, "Podfile");
      const podfile = fs.readFileSync(podfilePath, "utf8");

      if (podfile.includes(MARKER)) {
        return nextConfig;
      }

      const postInstallStart = "post_install do |installer|\n";
      if (!podfile.includes(postInstallStart)) {
        throw new Error(
          "Unable to patch posthog-react-native-plugin modulemap: post_install is missing.",
        );
      }

      fs.writeFileSync(
        podfilePath,
        podfile.replace(postInstallStart, `${postInstallStart}${MODULEMAP_FIX}`),
        "utf8",
      );
      return nextConfig;
    },
  ]);
};
