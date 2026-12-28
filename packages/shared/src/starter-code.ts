/**
 * Starter code (.ino) for one device (scope 1.3, DEV-04/05).
 *
 * The file depends on the device type, on WiFi or LTE, and on the device ID. Only the network code
 * that matches the device is included. WiFi names, passwords and the APN are never stored by the
 * console: the file has empty places for them, filled in by the person preparing the device.
 *
 * Messages follow the console's format (adapter.ts):
 *   readings  -> devices/{id}/telemetry  {"device","values":{...},"msgId","info":{"fw","rssi","sim"}}
 *   commands  <- devices/{id}/command    {"commandId","action":"on|off|auto|reboot|interval|schedule|ota",...}
 *   replies   -> devices/{id}/status     {"commandId","result":"ok"|...}
 */
import { getType, type DeviceTypeDef, type MetricDef } from './device-types.ts';

export interface StarterDevice {
  name: string;
  slug: string;
  typeKey: string;
  network: 'WiFi' | 'LTE';
  /** Live reporting interval in seconds. */
  intervalSec: number;
}

export interface StarterOptions {
  /** Broker host and port as configured on the server; a placeholder when not yet decided. */
  mqttHost: string;
  mqttPort: number;
  commandTopic: string;
  statusTopic: string;
  telemetryTopic: string;
  /** The public root certificates the server's own certificate is checked against, in PEM. */
  rootCertificates?: string;
}

/** Readings get their own prefix, so one named like something else in the file (Smart Home has "mode") cannot clash with it. */
const cIdent = (key: string) => `val_${key.replace(/[^A-Za-z0-9_]/g, '_')}`;
// Only characters that are safe inside a C string literal and a C comment.
const cText = (s: string) => s.replace(/[^\x20-\x7e]/g, '?').replace(/[\\"*/]/g, ' ');

function readingLine(m: MetricDef): string {
  const v = cIdent(m.key);
  if (m.kind === 'text') {
    return `  String ${v} = "";        // TODO: ${cText(m.label)}: read from your sensor`;
  }
  const unit = m.unit ? ` (${cText(m.unit)})` : '';
  return `  float ${v} = NAN;         // TODO: ${cText(m.label)}${unit}: read from your sensor`;
}

function valueLine(m: MetricDef): string {
  const v = cIdent(m.key);
  return m.kind === 'text'
    ? `  if (${v}.length()) values["${m.key}"] = ${v};`
    : `  if (!isnan(${v})) values["${m.key}"] = ${v};`;
}

function alarmCheck(type: DeviceTypeDef): string {
  const l = type.limit;
  if (!l) return '  return false;  // This type has no default limit; the console judges limits itself.';
  const m = type.metrics.find((x) => x.key === l.metric);
  if (!m || m.kind !== 'number') return '  return false;';
  const parts: string[] = [];
  if (l.low !== undefined) parts.push(`${cIdent(m.key)} < ${l.low}`);
  if (l.high !== undefined) parts.push(`${cIdent(m.key)} > ${l.high}`);
  return `  // Default limit for ${cText(type.label)}: ${cText(m.label)}${l.low !== undefined ? ` below ${l.low}` : ''}${l.high !== undefined ? ` above ${l.high}` : ''}.
  return !isnan(${cIdent(m.key)}) && (${parts.join(' || ')});`;
}

export function starterFileName(d: Pick<StarterDevice, 'slug'>): string {
  return `${d.slug.replace(/[^a-z0-9_-]/g, '_')}.ino`;
}

export function starterCode(d: StarterDevice, o: StarterOptions): string {
  const type = getType(d.typeKey);
  if (!type) throw new Error(`Unknown device type ${d.typeKey}`);
  const wifi = d.network === 'WiFi';
  const control = type.controllable;
  const labels = type.controlLabels;
  const metrics = type.metrics;

  const network = wifi ? `// ---------- Network: WiFi ----------
#include <WiFi.h>
#include <WiFiClientSecure.h>
const char* WIFI_NAME     = "";   // TODO: WiFi name (not stored by the console)
const char* WIFI_PASSWORD = "";   // TODO: WiFi password (not stored by the console)
WiFiClientSecure net;
WiFiClientSecure download;         // a second connection, for updates

void networkConnect() {
  if (WiFi.status() == WL_CONNECTED) return;
  WiFi.mode(WIFI_STA);
  WiFi.begin(idWifiName.c_str(), idWifiPassword.c_str());
  for (int i = 0; i < 60 && WiFi.status() != WL_CONNECTED; i++) delay(500);
}
bool networkUp() { return WiFi.status() == WL_CONNECTED; }
int signalDbm() { return WiFi.RSSI(); }
String simOperator() { return ""; }` : `// ---------- Network: LTE ----------
#define TINY_GSM_MODEM_SIM7600     // TODO: change if your board uses another modem
#include <TinyGsmClient.h>
#include <ESP_SSLClient.h>
#include <sys/time.h>
const char* APN      = "";         // TODO: SIM APN (not stored by the console)
const char* APN_USER = "";
const char* APN_PASS = "";
HardwareSerial modemSerial(1);
TinyGsm modem(modemSerial);
// The board itself encrypts and checks certificates; the modem only carries the data. So this works with any modem.
TinyGsmClient netPlain(modem, 0);
TinyGsmClient downloadPlain(modem, 1);
/** The library encrypts by itself only on well-known ports. This makes sure of it on every port, or does not connect. Names over 63 letters do not fit in it. */
struct SecureLink : public ESP_SSLClient2 {
  using ESP_SSLClient2::ESP_SSLClient2;
  int connect(const char* host, uint16_t port) override {
    if (strlen(host) > 63 || !ESP_SSLClient2::connect(host, port)) return 0;
    if (!isSecure()) connectSSL(host, port);
    if (isSecure()) return 1;
    stop();
    return 0;
  }
};
SecureLink net(netPlain);
SecureLink download(downloadPlain);  // a second connection, for updates

/** The clock comes from the mobile network. Certificates cannot be checked, and the schedule not followed, without it. */
void setClock() {
  if (time(nullptr) > 1700000000) return;
  int y, mo, d, h, mi, s; float zone;
  if (!modem.getNetworkTime(&y, &mo, &d, &h, &mi, &s, &zone) || y < 2024 || y > 2069) {
    modem.NTPServerSync("pool.ntp.org", 22);  // 22 quarter hours: India time. Read at the next try.
    return;
  }
  long days = (y - 1970) * 365L + (y - 1969) / 4;   // days before this year (right until 2099)
  const int before[] = {0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334};
  days += before[mo - 1] + d - 1 + ((y % 4 == 0 && mo > 2) ? 1 : 0);
  timeval now = {(time_t)(days * 86400L + h * 3600L + mi * 60L + s - lround(zone * 3600)), 0};
  settimeofday(&now, nullptr);
}

void networkConnect() {
  if (modem.isGprsConnected()) { setClock(); return; }
  modemSerial.begin(115200, SERIAL_8N1, 26, 27);  // TODO: modem RX, TX pins
  modem.restart();
  modem.waitForNetwork(60000L);
  modem.gprsConnect(idApn.c_str(), APN_USER, APN_PASS);
  setClock();
}
bool networkUp() { return modem.isGprsConnected(); }
int signalDbm() { int q = modem.getSignalQuality(); return (q == 99) ? 0 : -113 + 2 * q; }
String simOperator() { return modem.getOperator(); }`;

  const controlCode = control ? `
// ---------- Control (${cText(labels?.auto ?? 'Auto')}, ${cText(labels?.on ?? 'ON')}, ${cText(labels?.off ?? 'OFF')}) ----------
const int OUTPUT_PIN = 4;          // TODO: relay or driver pin
String mode = "auto";              // "auto", "on" or "off". Manual stays until the console changes it.
String todayOn = "", todayOff = "";  // Schedule for today from the console, kept for when the link is down.

void applyOutput(bool on) { digitalWrite(OUTPUT_PIN, on ? HIGH : LOW); }

// keepMode: sent by the console's own schedule or rule. The output changes, the device stays in Auto.
void handleControl(const String& action, bool keepMode) {
  if (keepMode) { if (mode == "auto") applyOutput(action == "on"); return; }
  mode = action;
  prefs.putString("mode", mode);
  if (action == "on") applyOutput(true);
  if (action == "off") applyOutput(false);
  // In "auto" the console switches the output by its schedule and rules.
}

/** While the link to the console is down, Auto follows the last schedule times received (India time). */
void followSchedule() {
  if (mode != "auto") return;
  struct tm now;
  if (!getLocalTime(&now, 10)) return;
  char hhmm[6];
  strftime(hhmm, sizeof(hhmm), "%H:%M", &now);
  if (todayOn == hhmm) applyOutput(true);
  if (todayOff == hhmm) applyOutput(false);
}
` : `
// This type is monitoring only: ON and OFF are not accepted.
void handleControl(const String&, bool) {}
void followSchedule() {}
`;

  return `/*
 * KGP Unified IoT Console: starter code
 * Device : ${cText(d.name)}
 * ID     : ${d.slug}
 * Type   : ${cText(type.label)}
 * Network: ${wifi ? 'WiFi' : 'LTE'}
 *
 * How to use:
 *  1. Open this file in Arduino IDE (board: ESP32).
 *  2. Fill in the ${wifi ? 'WiFi name and password' : 'SIM APN'} and the connection password below.
 *  3. Complete the lines marked TODO where the real sensor values are read.
 *  4. Upload it to the board once by USB.
 *
 * Updates over the air: raise FW_VERSION, compile, export the .bin file, and upload it on the console's
 * Updates page. One file serves every device of this type: after the first good connection the board keeps
 * its own ID, name, network details and password in its memory, and an update does not change them.
 * To give a board a new identity, choose Tools > Erase All Flash Before Sketch Upload once, and use USB.
 *
 * Libraries: PubSubClient, ArduinoJson (7.x)${wifi ? '' : ', TinyGSM, ESP_SSLClient'}, and Preferences and Update from the ESP32 board package.
 * Generated by the console. The device ID must stay exactly "${d.slug}": it forms the message address.
 */
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <Update.h>
#include <esp_ota_ops.h>
#include <psa/crypto.h>

const char* DEVICE_ID   = "${d.slug}";
const char* DEVICE_NAME = "${cText(d.name)}";
const char* FW_VERSION  = "1.0.0";   // Raise this for every build you upload on the Updates page.

const char* MQTT_HOST = "${cText(o.mqttHost)}";
const int   MQTT_PORT = ${o.mqttPort};
// {id} becomes this board's own ID.
const char* TOPIC_TELEMETRY = "${o.telemetryTopic.replace('{slug}', '{id}')}";
const char* TOPIC_COMMAND   = "${o.commandTopic.replace('{slug}', '{id}')}";
const char* TOPIC_STATUS    = "${o.statusTopic.replace('{slug}', '{id}')}";

// TODO: this device's connection password, made on its page in the console (Connection password). Keep it secret.
const char* DEVICE_PASSWORD = "";
// The public root certificates the server is checked against, for messages and for updates.
const char* CA_CERT = ${o.rootCertificates ? `R"PEM(
${o.rootCertificates.trim()}
)PEM"` : '""'};

// ---------- Identity ----------
// What this board really uses: from its memory if it was connected before, else from this file.
Preferences prefs;
String idDevice, idName, idPassword${wifi ? ', idWifiName, idWifiPassword' : ', idApn'};
bool identitySaved = false;

void loadIdentity(${wifi ? 'const char* wifiName, const char* wifiPassword' : 'const char* apn'}) {
  identitySaved = prefs.getBool("saved", false);
  idDevice = identitySaved ? prefs.getString("id") : String(DEVICE_ID);
  idName   = identitySaved ? prefs.getString("name") : String(DEVICE_NAME);
  idPassword = identitySaved ? prefs.getString("pw") : String(DEVICE_PASSWORD);
${wifi ? '  idWifiName     = identitySaved ? prefs.getString("wn") : String(wifiName);\n  idWifiPassword = identitySaved ? prefs.getString("wp") : String(wifiPassword);' : '  idApn = identitySaved ? prefs.getString("apn") : String(apn);'}
}

/** Kept only after the details have worked, so a typing mistake can be corrected with a normal upload. */
void saveIdentity() {
  if (identitySaved) return;
  prefs.putString("id", idDevice); prefs.putString("name", idName);
  prefs.putString("pw", idPassword);
${wifi ? '  prefs.putString("wn", idWifiName); prefs.putString("wp", idWifiPassword);' : '  prefs.putString("apn", idApn);'}
  prefs.putBool("saved", true);
  identitySaved = true;
}
String topicOf(const char* pattern) { String t = pattern; t.replace("{id}", idDevice); return t; }

${network}

PubSubClient mqtt(net);
unsigned long msgId = 0;

// Reporting interval: the console sends a new one (live or idle, and faster for a while in Live view).
unsigned long intervalMs = ${d.intervalSec * 1000}UL;
unsigned long normalIntervalMs = ${d.intervalSec * 1000}UL;
unsigned long fastUntil = 0;
unsigned long lastSent = 0;
unsigned long rebootAt = 0;
${controlCode}
// ---------- Readings ----------
${metrics.map((m) => `${m.kind === 'text' ? 'String' : 'float'} ${cIdent(m.key)}${m.kind === 'text' ? ' = ""' : ' = NAN'};`).join('\n')}

void readSensors() {
${metrics.map((m) => readingLine(m).replace(/^ {2}(String|float) /, '  ').replace(/ = (""|NAN);/, ' = $1;')).join('\n')}
}

/** Faults and alarms are sent at once, whatever the interval (DEV-21). */
bool alarmNow() {
${alarmCheck(type)}
}

void sendReadings() {
  JsonDocument doc;
  doc["device"] = idName;
  doc["msgId"] = ++msgId;
  JsonObject values = doc["values"].to<JsonObject>();
${metrics.map(valueLine).join('\n')}
  JsonObject info = doc["info"].to<JsonObject>();
  info["fw"] = FW_VERSION;
  int rssi = signalDbm(); if (rssi < 0) info["rssi"] = rssi;
  String sim = simOperator(); if (sim.length()) info["sim"] = sim;
  // If this board has GPS, send its position too; the console then shows where the device really is:
  // doc["gps"]["lat"] = latitude; doc["gps"]["lng"] = longitude;
  char buf[1024];
  size_t n = serializeJson(doc, buf, sizeof(buf));
  mqtt.publish(topicOf(TOPIC_TELEMETRY).c_str(), (const uint8_t*)buf, n, false);
  lastSent = millis();
}

void reply(const char* commandId, const char* result) {
  JsonDocument doc;
  doc["commandId"] = commandId;
  doc["result"] = result;
  char buf[160];
  size_t n = serializeJson(doc, buf, sizeof(buf));
  mqtt.publish(topicOf(TOPIC_STATUS).c_str(), (const uint8_t*)buf, n, false);
}

// ---------- Updates over the air ----------
// Asked for by a command, done from loop(), so the message buffer is free again.
String otaId, otaUrl, otaSha;

void otaSay(const char* stage, int progress, const char* result) {
  JsonDocument doc;
  doc["commandId"] = otaId;
  doc["stage"] = stage;
  if (progress >= 0) doc["progress"] = progress;
  if (result) doc["result"] = result;
  char buf[200];
  size_t n = serializeJson(doc, buf, sizeof(buf));
  mqtt.publish(topicOf(TOPIC_STATUS).c_str(), (const uint8_t*)buf, n, false);
  mqtt.loop();
}

/** Downloads into the spare half of the memory. The running version is untouched until the file is complete and checked. */
const char* otaRun() {
  if (!otaUrl.startsWith("https://")) return "address_not_secure";
  int slash = otaUrl.indexOf('/', 8);
  String host = otaUrl.substring(8, slash), path = otaUrl.substring(slash);
  download.setCACert(CA_CERT);
  if (!download.connect(host.c_str(), 443)) return "download_no_connection";
  download.print("GET " + path + " HTTP/1.0\\r\\nHost: " + host + "\\r\\nConnection: close\\r\\n\\r\\n");
  String line = download.readStringUntil('\\n');
  if (line.indexOf(" 200") < 0) return "download_refused";
  size_t size = 0;
  while ((line = download.readStringUntil('\\n')).length() > 1) {
    line.toLowerCase();
    if (line.startsWith("content-length:")) size = line.substring(15).toInt();
  }
  if (!size || !Update.begin(size)) return "no_space";
  psa_crypto_init();
  psa_hash_operation_t sha = PSA_HASH_OPERATION_INIT;
  if (psa_hash_setup(&sha, PSA_ALG_SHA_256) != PSA_SUCCESS) { Update.abort(); return "check_not_possible"; }
  uint8_t buf[1024];
  size_t got = 0;
  int told = -1;
  unsigned long last = millis();
  while (got < size) {
    int n = download.read(buf, min(sizeof(buf), size - got));
    if (n <= 0) {
      if (millis() - last > 30000) { psa_hash_abort(&sha); Update.abort(); return "download_stopped"; }
      delay(10);
      continue;
    }
    last = millis();
    if (Update.write(buf, n) != (size_t)n) { psa_hash_abort(&sha); Update.abort(); return "write_failed"; }
    psa_hash_update(&sha, buf, n);
    got += n;
    int p = got * 100 / size;
    if (p / 10 != told / 10 || told < 0) { told = p; otaSay("downloading", p, nullptr); }
  }
  uint8_t sum[32];
  size_t sumLen = 0;
  if (psa_hash_finish(&sha, sum, sizeof(sum), &sumLen) != PSA_SUCCESS || sumLen != sizeof(sum)) { Update.abort(); return "check_not_possible"; }
  String hex;
  for (uint8_t b : sum) { char h[3]; sprintf(h, "%02x", b); hex += h; }
  if (!hex.equalsIgnoreCase(otaSha)) { Update.abort(); return "file_damaged"; }
  otaSay("installing", -1, nullptr);
  if (!Update.end()) return "install_failed";
  return nullptr;
}

/** Tells the board to keep a new version only after it has reached the console; otherwise it goes back by itself. */
extern "C" bool verifyRollbackLater() { return true; }

// ---------- Commands from the console ----------
void onMessage(char* topic, byte* payload, unsigned int length) {
  JsonDocument doc;
  if (deserializeJson(doc, payload, length)) return;
  const char* id = doc["commandId"] | "";
  String action = doc["action"] | "";
  if (action == "on" || action == "off" || action == "auto") {
    ${control ? 'handleControl(action, doc["keepMode"] | false); reply(id, "ok");' : 'reply(id, "not_supported");'}
  } else if (action == "reboot") {
    reply(id, "ok");
    rebootAt = millis() + 1000;
  } else if (action == "interval") {
    unsigned long s = doc["seconds"] | 0;
    unsigned long forSec = doc["forSec"] | 0;
    if (s >= 5) {
      if (forSec > 0) { intervalMs = s * 1000UL; fastUntil = millis() + forSec * 1000UL; }
      else { normalIntervalMs = s * 1000UL; intervalMs = normalIntervalMs; prefs.putULong("interval", normalIntervalMs); }
      reply(id, "ok");
    } else reply(id, "bad_interval");
  } else if (action == "schedule") {
    ${control ? 'todayOn = String(doc["on"] | ""); todayOff = String(doc["off"] | ""); prefs.putString("on", todayOn); prefs.putString("off", todayOff); reply(id, "ok");' : 'reply(id, "not_supported");'}
  } else if (action == "ota") {
    otaId = id; otaUrl = String(doc["url"] | ""); otaSha = String(doc["sha256"] | "");
    otaSay("starting", 0, "ok");
  } else {
    reply(id, "unknown_action");
  }
}

void mqttConnect() {
  net.setCACert(CA_CERT);
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setCallback(onMessage);
  mqtt.setBufferSize(1024);
  while (!mqtt.connected()) {
    followSchedule();
    networkConnect();
    if (mqtt.connect(idDevice.c_str(), idDevice.c_str(), idPassword.c_str())) {
      mqtt.subscribe(topicOf(TOPIC_COMMAND).c_str(), 1);
      saveIdentity();
      esp_ota_mark_app_valid_cancel_rollback();  // this version works: keep it
    } else {
      // A new version that cannot reach the console in 10 minutes restarts, and the board returns to the old one.
      esp_ota_img_states_t state;
      if (millis() > 600000UL && esp_ota_get_state_partition(esp_ota_get_running_partition(), &state) == ESP_OK && state == ESP_OTA_IMG_PENDING_VERIFY) ESP.restart();
      delay(5000);
    }
  }
}

void setup() {
  Serial.begin(115200);
  prefs.begin("kgp", false);
  loadIdentity(${wifi ? 'WIFI_NAME, WIFI_PASSWORD' : 'APN'});
  normalIntervalMs = prefs.getULong("interval", normalIntervalMs);
  intervalMs = normalIntervalMs;
${control ? '  pinMode(OUTPUT_PIN, OUTPUT);\n  mode = prefs.getString("mode", "auto");\n  todayOn = prefs.getString("on", "");\n  todayOff = prefs.getString("off", "");\n  if (mode == "on") applyOutput(true);\n  if (mode == "off") applyOutput(false);\n' : ''}  networkConnect();
${wifi ? '  configTime(19800, 0, "pool.ntp.org");  // India time, for the schedule' : '  net.setBufferSizes(16384, 1024);       // room for the largest message the other side may send\n  download.setBufferSizes(16384, 1024);\n  setenv("TZ", "IST-5:30", 1);           // India time, for the schedule\n  tzset();'}
  mqttConnect();
  readSensors();
  sendReadings();
}

void loop() {
  if (!mqtt.connected()) mqttConnect();
  mqtt.loop();
  if (otaId.length()) {
    const char* problem = otaRun();
    if (problem) otaSay("failed", -1, problem);
    else { delay(500); ESP.restart(); }
    otaId = "";
  }
  if (rebootAt && millis() > rebootAt) ESP.restart();
  if (fastUntil && millis() > fastUntil) { fastUntil = 0; intervalMs = normalIntervalMs; }
  static unsigned long lastRead = 0;
  if (millis() - lastRead >= 1000) {
    lastRead = millis();
    readSensors();
    static bool wasAlarm = false;
    bool alarm = alarmNow();
    if (alarm && !wasAlarm) sendReadings();
    wasAlarm = alarm;
  }
  if (millis() - lastSent >= intervalMs) sendReadings();
}
`;
}
