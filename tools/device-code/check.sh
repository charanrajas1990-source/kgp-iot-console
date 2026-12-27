#!/bin/bash
# Compiles the starter code of every device type for a real ESP32 board. Nothing is sent to a board.
#   tools/device-code/check.sh <folder>            all 29 types, WiFi and LTE
#   tools/device-code/check.sh <folder> motor-lte  only the ones named
# The first run downloads Arduino's compiler, the ESP32 board package and four libraries (about 5 GB) into <folder>.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
[ $# -ge 1 ] || { sed -n '2,6p' "$0"; exit 2; }
mkdir -p "$1"; work="$(cd "$1" && pwd)"; shift
cd "$work"
if [ ! -x arduino-cli ]; then
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) f=macOS_ARM64 ;; Darwin-*) f=macOS_64bit ;; Linux-aarch64) f=Linux_ARM64 ;; *) f=Linux_64bit ;;
  esac
  curl -fsSL "https://downloads.arduino.cc/arduino-cli/arduino-cli_1.6.1_$f.tar.gz" | tar xz arduino-cli
fi
cat > cfg.yaml <<Y
board_manager: { additional_urls: ["https://espressif.github.io/arduino-esp32/package_esp32_index.json"] }
directories: { data: "$work/data", downloads: "$work/dl", user: "$work/user" }
metrics: { enabled: false }
network: { connection_timeout: 7200s }
build_cache: { path: "$work/cache" }
Y
cli() { ./arduino-cli --config-file cfg.yaml "$@"; }
if ! cli core list | grep -q 'esp32:esp32 *4\.0\.0'; then cli core update-index; cli core install esp32:esp32@4.0.0; fi
if ! cli lib list | grep -q ESP_SSLClient; then cli lib install PubSubClient@2.8 ArduinoJson@7.4.3 TinyGSM@0.13.0-rc.1 ESP_SSLClient@3.1.4; fi
rm -rf "$work/sketches" "$work/logs"; mkdir -p "$work/sketches" "$work/logs"
"$root/node_modules/.bin/tsx" "$root/tools/device-code/generate.ts" "$work/sketches"
cat > one.sh <<'O'
#!/bin/bash
rm -rf "build/$1"; trap 'rm -rf "build/$1"' EXIT   # always from scratch: a stopped run must not leave half-built parts
if ./arduino-cli --config-file cfg.yaml compile -b esp32:esp32:esp32 --warnings default --build-path "$PWD/build/$1" "sketches/$1" > "logs/$1.log" 2>&1
then echo "ok   $1 $(grep -oE '\([0-9]+%\) of program' "logs/$1.log")$(grep -E "sketches/$1.*warning:" "logs/$1.log" | head -3)"
else echo "FAIL $1 $(grep -m3 'error' "logs/$1.log")"; exit 1; fi
O
if [ $# -gt 0 ]; then list="$(printf '%s\n' "$@")"; else list="$(ls sketches)"; fi
if printf '%s\n' "$list" | xargs -P "${JOBS:-4}" -n 1 bash one.sh; then echo "All $(printf '%s\n' "$list" | wc -l | tr -d ' ') compiled."; else echo "Some did not compile; see $work/logs."; exit 1; fi
