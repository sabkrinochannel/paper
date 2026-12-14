#!/usr/bin/env bash
# Builds Paper.apk without Gradle, using Ubuntu's Android tools:
#   apt-get update && apt-get install -y aapt apksigner zipalign android-sdk-platform-23 dalvik-exchange
# Run `node scripts/build.mjs` in the repo root first so assets/www holds the current web core.
# The signing key is created once in android/keystore/ and must be kept (and kept private):
# updates only install over an APK signed with the same key.
set -euo pipefail
cd "$(dirname "$0")"
export JAVA_TOOL_OPTIONS=
SDK_JAR=${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}
OUT=build
rm -rf "$OUT"; mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/dex"
[ -f assets/www/index.html ] || { echo "assets/www is missing: run node scripts/build.mjs first" >&2; exit 1; }

aapt package -f -m -J "$OUT/gen" -M AndroidManifest.xml -S res -A assets -I "$SDK_JAR" -F "$OUT/paper-unsigned.apk"
javac -nowarn -source 8 -target 8 -encoding UTF-8 -bootclasspath "$SDK_JAR" -d "$OUT/classes" \
  $(find src "$OUT/gen" -name '*.java') 2>&1 | grep -v "bootstrap class path\|warning: \[options\]" || true
[ -n "$(find "$OUT/classes" -name 'MainActivity.class')" ] || { echo "javac failed" >&2; exit 1; }
dalvik-exchange --dex --min-sdk-version=24 --output="$OUT/dex/classes.dex" "$OUT/classes"
(cd "$OUT/dex" && zip -q -u ../paper-unsigned.apk classes.dex)
zipalign -f -p 4 "$OUT/paper-unsigned.apk" "$OUT/paper-aligned.apk"

mkdir -p keystore
if [ ! -f keystore/paper-release.jks ]; then
  PASS=$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 20)
  keytool -genkeypair -keystore keystore/paper-release.jks -alias paper -keyalg RSA -keysize 3072 -validity 10000 \
    -storepass "$PASS" -keypass "$PASS" -dname "CN=Paper, O=Paper" >/dev/null 2>&1
  echo "$PASS" > keystore/password.txt
  echo "Created a new signing key in android/keystore/ (keep it safe and private)."
fi
PASS=$(cat keystore/password.txt)
apksigner sign --ks keystore/paper-release.jks --ks-key-alias paper --ks-pass "pass:$PASS" --key-pass "pass:$PASS" \
  --out "$OUT/Paper.apk" "$OUT/paper-aligned.apk"
apksigner verify --print-certs "$OUT/Paper.apk" | head -2
aapt dump badging "$OUT/Paper.apk" | grep -E "^package|sdkVersion|launchable" || true
echo "Built $OUT/Paper.apk"
