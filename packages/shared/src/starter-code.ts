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
}

const cIdent = (key: string) => key.replace(/[^A-Za-z0-9_]/g, '_');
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
  const topic = (pattern: string) => pattern.replace('{slug}', d.slug);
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

void networkConnect() {
  if (WiFi.status() == WL_CONNECTED) return;
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_NAME, WIFI_PASSWORD);
  for (int i = 0; i < 60 && WiFi.status() != WL_CONNECTED; i++) delay(500);
}
bool networkUp() { return WiFi.status() == WL_CONNECTED; }
int signalDbm() { return WiFi.RSSI(); }
String simOperator() { return ""; }` : `// ---------- Network: LTE ----------
#define TINY_GSM_MODEM_SIM7600     // TODO: change if your board uses another modem
#include <TinyGsmClient.h>
const char* APN      = "";         // TODO: SIM APN (not stored by the console)
const char* APN_USER = "";
const char* APN_PASS = "";
HardwareSerial modemSerial(1);
TinyGsm modem(modemSerial);
TinyGsmClientSecure net(modem);

void networkConnect() {
  if (modem.isGprsConnected()) return;
  modemSerial.begin(115200, SERIAL_8N1, 26, 27);  // TODO: modem RX, TX pins
  modem.restart();
  modem.waitForNetwork(60000L);
  modem.gprsConnect(APN, APN_USER, APN_PASS);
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
 *  2. Fill in the ${wifi ? 'WiFi name and password' : 'SIM APN'} and the broker certificate below.
 *  3. Complete the lines marked TODO where the real sensor values are read.
 *  4. Compile, export the .bin file, and upload it on the console's OTA page.
 *
 * Libraries: PubSubClient, ArduinoJson (7.x)${wifi ? '' : ', TinyGSM'}, Preferences, HTTPUpdate.
 * Generated by the console. The device ID must stay exactly "${d.slug}": it forms the message address.
 */
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <HTTPUpdate.h>

const char* DEVICE_ID   = "${d.slug}";
const char* DEVICE_NAME = "${cText(d.name)}";
const char* FW_VERSION  = "1.0.0";   // Raise this for every build you upload on the OTA page.

const char* MQTT_HOST = "${cText(o.mqttHost)}";
const int   MQTT_PORT = ${o.mqttPort};
const char* TOPIC_TELEMETRY = "${topic(o.telemetryTopic)}";
const char* TOPIC_COMMAND   = "${topic(o.commandTopic)}";
const char* TOPIC_STATUS    = "${topic(o.statusTopic)}";

// TODO: broker CA certificate and this device's certificate and key, as given for this device.
const char* CA_CERT = "";
const char* DEVICE_CERT = "";
const char* DEVICE_KEY = "";

${network}

PubSubClient mqtt(net);
Preferences prefs;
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
  doc["device"] = DEVICE_NAME;
  doc["msgId"] = ++msgId;
  JsonObject values = doc["values"].to<JsonObject>();
${metrics.map(valueLine).join('\n')}
  JsonObject info = doc["info"].to<JsonObject>();
  info["fw"] = FW_VERSION;
  int rssi = signalDbm(); if (rssi < 0) info["rssi"] = rssi;
  String sim = simOperator(); if (sim.length()) info["sim"] = sim;
  char buf[1024];
  size_t n = serializeJson(doc, buf, sizeof(buf));
  mqtt.publish(TOPIC_TELEMETRY, (const uint8_t*)buf, n, false);
  lastSent = millis();
}

void reply(const char* commandId, const char* result) {
  JsonDocument doc;
  doc["commandId"] = commandId;
  doc["result"] = result;
  char buf[160];
  size_t n = serializeJson(doc, buf, sizeof(buf));
  mqtt.publish(TOPIC_STATUS, (const uint8_t*)buf, n, false);
}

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
    const char* url = doc["url"] | "";
    reply(id, "ok");
    mqtt.disconnect();
    // The console checks the file before sending the link. The board checks the image while writing it.
    t_httpUpdate_return r = httpUpdate.update(net, url);
    if (r != HTTP_UPDATE_OK) { mqttConnect(); reply(id, "update_failed"); }
  } else {
    reply(id, "unknown_action");
  }
}

void mqttConnect() {
  net.setCACert(CA_CERT);
  net.setCertificate(DEVICE_CERT);
  net.setPrivateKey(DEVICE_KEY);
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setCallback(onMessage);
  mqtt.setBufferSize(1024);
  while (!mqtt.connected()) {
    followSchedule();
    networkConnect();
    if (mqtt.connect(DEVICE_ID)) mqtt.subscribe(TOPIC_COMMAND, 1);
    else delay(5000);
  }
}

void setup() {
  Serial.begin(115200);
  prefs.begin("kgp", false);
  normalIntervalMs = prefs.getULong("interval", normalIntervalMs);
  intervalMs = normalIntervalMs;
${control ? '  pinMode(OUTPUT_PIN, OUTPUT);\n  mode = prefs.getString("mode", "auto");\n  todayOn = prefs.getString("on", "");\n  todayOff = prefs.getString("off", "");\n  if (mode == "on") applyOutput(true);\n  if (mode == "off") applyOutput(false);\n' : ''}  networkConnect();
  configTime(19800, 0, "pool.ntp.org");  // India time, for the schedule
  mqttConnect();
  readSensors();
  sendReadings();
}

void loop() {
  if (!mqtt.connected()) mqttConnect();
  mqtt.loop();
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
