#include <WiFi.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <Preferences.h>
#include <WebSocketsClient.h>
#include <DHT.h>
#include <Wire.h>
#include <IRremoteESP8266.h>
#include <IRrecv.h>
#include <IRsend.h>
#include <IRutils.h>
#include <IRac.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <LittleFS.h>
#include <ArduinoJson.h>
#include <Update.h>
#include <esp_ota_ops.h>
#include <esp_timer.h>
#include <esp_system.h>
#include <mbedtls/md.h>
#include <esp32/rom/crc.h>
#include <string.h>
#include <new>

#include "root_ca.h"
#include "mesh.h"
#include "reconexao_wifi.h"
#include "aht10.h"

#ifndef FW_VERSAO
#define FW_VERSAO "0.0.0-dev"
#endif

#define DHTPIN 14
#define DHTTYPE DHT11
#define AHT10_SDA_PIN 21
#define AHT10_SCL_PIN 22
#define IR_RECV_PIN 15
#define IR_SEND_PIN 4
#define BUZZER_PIN 27
#define ACTION_SWITCH_PIN 26
#define ACTION_SWITCH_ACTIVE_LEVEL LOW
#define NETWORK_LED_PIN 25
#define NETWORK_LED_ACTIVE_LEVEL HIGH

#define CAPTURE_BUFFER_SIZE 1024
#define IR_CAPTURE_TIMEOUT_MS 50
#define HTTP_CLIENT_TIMEOUT_MS 2500
#define HTTP_TLS_HANDSHAKE_TIMEOUT_S 10
#define MAX_RAW_IR_ENTRIES CAPTURE_BUFFER_SIZE
#define MAX_RAW_IR_DURACAO_US 2000000UL

const float AC_TEMP_MIN = 16.0;
const float AC_TEMP_MAX = 30.0;

const unsigned long SERVER_HEARTBEAT_INTERVAL = 30000;
const unsigned long TELEMETRY_WS_INTERVAL = 10000;
const unsigned long SENSOR_READ_INTERVAL = 2500;
const unsigned long AHT10_ESPERA_MEDICAO_MS = 80;
const unsigned long AHT10_RELEITURA_MS = 20;
const unsigned long AHT10_SONDAGEM_INTERVALO_MS = 60000;
const uint16_t AHT10_I2C_TIMEOUT_MS = 10;
const unsigned long WS_RECONNECT_INTERVAL_MS = 5000;
const unsigned long IDENTIFICACAO_INTERVAL_MS = 60000;
const unsigned long IDENTIFICACAO_PENDENTE_INTERVAL_MS = 15000;
const unsigned long INTERVALO_RECONEXAO_WIFI_MS = 30000;
const unsigned long WIFI_TENTATIVA_DURACAO_MS = 15000;
const unsigned long NETWORK_LED_SHORT_BLINK_MS = 200;
const unsigned long NETWORK_LED_LONG_BLINK_MS = 1200;
const unsigned long AP_AUTOMATICO_CARENCIA_MS = 3 * INTERVALO_RECONEXAO_WIFI_MS;
const char SERVER_IDENTIFICACAO_PATH[] = "/dispositivo/identificar";
const char SERVER_HEARTBEAT_PATH[] = "/dispositivo/heartbeat";
const char DEVICE_WS_PATH[] = "/ws/dispositivo";
const char AP_PASSWORD_PADRAO[] = "remoteifes";
const char MESH_ID_PADRAO[] = "52454d494645";

const unsigned long ACTION_SWITCH_DEBOUNCE_MS = 40;
const uint64_t ACTION_SWITCH_AMOSTRA_US = 10000;
const unsigned long AP_SWITCH_HOLD_MS = 5000;
const unsigned long AP_TEMPORARIO_TIMEOUT_MS = 600000;
const unsigned long BUZZER_MIN_MS = 60;
const unsigned long BUZZER_ANTECEDENCIA_IR_MS = 100;
const uint32_t FAILSAFE_CARRIER_MIN_HZ = 20000;
const uint32_t FAILSAFE_CARRIER_MAX_HZ = 60000;
const char DEVICE_ROLE_TRANSMITTER[] = "transmitter";
const char DEVICE_ROLE_CLONER[] = "cloner";

const unsigned long OTA_SELFTEST_TIMEOUT_MS = 90000;
const unsigned long OTA_CONFIRMACAO_INTERVALO_MS = 5000;
const unsigned long OTA_HTTP_TIMEOUT_MS = 20000;
const unsigned long OTA_TOTAL_TIMEOUT_MS = 600000;
const size_t OTA_BUFFER_BYTES = 1024;
const unsigned long OTA_PROGRESSO_INTERVALO_BYTES = 65536;

enum RuntimeMode {
  RUNTIME_OPERATION = 0,
  RUNTIME_CONFIG_IDLE = 1,
  RUNTIME_CONFIG_CLONE = 2
};

enum WifiState {
  WIFI_ESTADO_DESCONECTADO = 0,
  WIFI_ESTADO_CONECTADO = 1
};

enum ServerWsState {
  WS_ESTADO_DESCONECTADO = 0,
  WS_ESTADO_CONECTADO = 1
};

enum NetworkLedState {
  NETWORK_LED_SEM_REDE = 0,
  NETWORK_LED_CONECTANDO = 1,
  NETWORK_LED_SERVIDOR_INDISPONIVEL = 2,
  NETWORK_LED_SERVIDOR_CONECTADO = 3
};

const uint32_t FAILSAFE_REC_MAGIC = 0x53464952UL;
const uint16_t FAILSAFE_REC_VERSAO = 1;
const char FAILSAFE_REC_KEY[] = "fsRec";
const char FAILSAFE_LATCH_KEY[] = "fsLatch";
const char OTA_TENTATIVA_KEY[] = "otaTent";
const char OTA_SHA_KEY[] = "otaSha";
const uint8_t OTA_VALIDADO_MAX_ENVIOS = 10;
uint8_t otaValidadoEnvios = 0;

struct __attribute__((packed)) FailsafeRecordHeader {
  uint32_t magic;
  uint16_t versao;
  uint16_t length;
  uint32_t carrierHz;
  int32_t protocolRecordId;
  uint32_t crc32;
};

struct FailsafeCache {
  bool valido = false;
  uint16_t length = 0;
  uint32_t carrierHz = 0;
  int protocolRecordId = -1;
};

FailsafeCache failsafeCache;
bool failsafeLatched = false;

struct UltimoComandoIR {
  bool valido = false;
  String tipo;
  int protocolo = -1;
  float temp = 0;
  bool power = false;
  bool turbo = false;
  bool swing = false;
  String fan;
  unsigned long timestampMs = 0;
};

WebServer server(80);
WebSocketsClient wsCliente;
DNSServer dnsServer;
Preferences preferences;
DHT dht(DHTPIN, DHTTYPE);

IRrecv irrecv(IR_RECV_PIN, CAPTURE_BUFFER_SIZE, IR_CAPTURE_TIMEOUT_MS, true);
IRsend irsend(IR_SEND_PIN);
IRac universalAC(IR_SEND_PIN);
decode_results results;

bool isCapturing = false;
bool receptorIrLigado = false;
bool apModeActive = false;
bool apIniciado = false;
bool apExigirCredencial = false;
bool portalRegistrado = false;
unsigned long apTemporarioAte = 0;
bool apAberturaAutomatica = false;
unsigned long servidorIndisponivelDesde = 0;
String apPasswordAtiva;
String deviceRole = DEVICE_ROLE_TRANSMITTER;
bool actionSwitchRawActive = false;
bool actionSwitchStableActive = false;
bool actionSwitchLongPressConsumed = false;
unsigned long actionSwitchLastChangeMs = 0;
unsigned long actionSwitchPressedSinceMs = 0;
esp_timer_handle_t timerSwitchAcao = nullptr;
portMUX_TYPE muxSwitchAcao = portMUX_INITIALIZER_UNLOCKED;
bool switchToqueCurtoPendente = false;
bool switchToqueLongoPendente = false;
unsigned long buzzerDesligarEm = 0;
RuntimeMode runtimeMode = RUNTIME_OPERATION;
WifiState estadoWifi = WIFI_ESTADO_DESCONECTADO;
ServerWsState estadoWsServidor = WS_ESTADO_DESCONECTADO;
NetworkLedState estadoLedRede = NETWORK_LED_SEM_REDE;
unsigned long estadoLedRedeAlteradoEm = 0;
int8_t nivelLedRede = -1;

unsigned long lastSensorRead = 0;
unsigned long lastHeartbeat = 0;
unsigned long lastTelemetryWs = 0;
bool lastKnownPower = false;
bool powerConhecido = false;
uint32_t ultimaVersaoEstado = 0;
bool versaoEstadoConhecida = false;
uint32_t ultimaVersaoRecebida = 0;
bool versaoRecebidaConhecida = false;
UltimoComandoIR ultimoComando;

float ultimaLeituraTemp = NAN;
float ultimaLeituraHum = NAN;
bool aht10Presente = false;
bool aht10MedicaoPendente = false;
unsigned long aht10MedicaoDisparadaEm = 0;
unsigned long aht10EsperaAtualMs = AHT10_ESPERA_MEDICAO_MS;
uint8_t aht10Releituras = 0;
uint8_t aht10Falhas = 0;
unsigned long aht10UltimaSondagem = 0;
bool dhtIniciado = false;

bool wifiConectadoAnteriormente = false;
volatile uint8_t ultimoMotivoWifi = 0;
uint32_t quedasWifi = 0;
uint32_t quedasWs = 0;
int8_t ultimoRssiWifi = 0;
unsigned long wsConectadoEm = 0;
const char* motivoReinicio = "desconhecido";
unsigned long ultimaTentativaReconexao = 0;
unsigned long wifiDesconectadoDesde = 0;
unsigned long ultimaIdentificacao = 0;
unsigned long reinicioAgendadoEm = 0;
bool wsConfigurado = false;
bool canalMalhaAnterior = false;
String salaWsConfigurada;
bool littleFsOk = false;

bool otaPendenteValidacao = false;
bool otaAutovalidacaoFalhou = false;
unsigned long otaValidacaoLimite = 0;
bool otaEmAndamento = false;
bool credencialAlterada = false;

struct OfertaOta {
  bool pendente = false;
  String versao;
  String sha256;
  size_t tamanho = 0;
  String caminho;
  String tentativa;
};

OfertaOta ofertaOta;

String salaId;
String serverHost;
int serverPort = 0;
String tlsModo;
String deviceId;
String deviceSecret;
String apPassword;
unsigned long lastComandoAceito = 0;
const unsigned long INTERVALO_MINIMO_COMANDO_MS = 400;

void startAPMode();
void desligarPontoDeAcessoSeAtivo();
void aplicarPontoDeAcesso(bool manterSta);
IPAddress enderecoDoPontoDeAcesso(bool manterSta);
void aplicarPoliticaApDoServidor(JsonDocument& doc);
bool gravarChaveNvsVerificada(const char* chave, const String& valor);
void restaurarChaveNvs(const char* chave, const String& valor);
void registrarPortal();
void abrirApTemporario();
void encerrarApTemporario();
void atualizarApAutomatico();
bool servidorIndisponivelAlemDaCarencia();
void handleSetup();
void handleSaveSetup();
bool requisicaoPortalPermitida();
String escaparHtml(const String& valor);
void handleIRCapture();
void sendRawIR(const uint16_t* rawData, uint16_t length, uint16_t frequency);
void sendKnownACState(decode_type_t protocol, float temp, bool power, bool turbo, const String& fan, bool swing);
void atualizarLeituraSensores();
bool iniciarAht10();
bool escreverComandoAht10(const uint8_t comando[3]);
void concluirMedicaoAht10();
void iniciarDht();
void sondarAht10();
void registrarFalhaAht10();
const char* sensorAtualTexto();
String urlServidor(const char* path);
int executarHttpPost(const String& url, const String& payload, String& resposta);
bool sendHttpPost(const String& url, const String& payload);
void sendHeartbeat();
void reportComando(const String& cmd, const String& valor);
void gerenciarConexaoWifi();
void reemitirConexaoWifi(unsigned long semAssociacaoMs);
void atualizarLedRede();
NetworkLedState estadoDaRedeParaLed(unsigned long agora);
void escreverLedRede(bool aceso);
bool configuracaoValida();
bool comandoPermitidoAgora();
void conectarWsServidor();
void handleWsServidorEvent(WStype_t type, uint8_t* payload, size_t length);
void processarComandoServidor(uint8_t* payload, size_t length);
void enviarTelemetriaWs();
bool canalServidorAberto();
bool enviarAoServidor(String& payload);
void configurarMalha();
void escoarMalhaParaServidor();
void enviarModoAlterado();
void enviarInfoDispositivo();
void preencherVersaoEstado(JsonDocument& doc);
const char* modoAtualTexto();
void identificarSalaNoServidor();
void agendarReinicio(unsigned long esperaMs);
void verificarValidacaoOta();
void aplicarCredencial(JsonDocument& doc);
void iniciarOtaOferta(JsonDocument& doc);
void executarOtaPendente();
void reportarOtaResultado(bool ok, const String& erro);
void reportarOtaProgresso(size_t recebido, size_t total);
void reportarOtaValidado();
void concluirEvidenciaOta(JsonDocument& doc);
bool versaoSemanticaMenor(const String& candidata, const String& atual);
bool moduloClonador();
void aplicarPapelDoServidor(JsonDocument& doc);
void entrarModoClone();
void sairModoClone();
void descartarCapturaSemMemoria(const String& protocolName);
void ligarReceptorIr();
void desligarReceptorIr();
void pausarReceptorIr();
void retomarReceptorIr();
void iniciarAvisoBuzzer();
void avisarAntesDoIr();
void atualizarBuzzer();
bool failsafeConfigurado();
uint16_t failsafePulsosSalvos();
uint32_t failsafeCarrierHzSalvo();
int failsafeProtocolRecordIdSalvo();
bool failsafeIgualAoSalvo(const uint16_t* rawData, uint16_t length, uint32_t carrierHz, int protocolRecordId);
bool salvarFailsafeRaw(const uint16_t* rawData, uint16_t length, uint32_t carrierHz, int protocolRecordId);
void limparFailsafeRaw();
bool transmitirFailsafeSalvo();
uint32_t crcRegistroFailsafe(const FailsafeRecordHeader& cabecalho, const uint16_t* rawData);
bool lerRegistroFailsafe(FailsafeRecordHeader& cabecalho, uint16_t* rawData, uint16_t capacidade);
void carregarFailsafeCache();
void migrarFailsafeLegado();
bool duracaoRawAceitavel(const uint16_t* rawData, uint16_t length);
void definirFailsafeLatch(bool ativo);
void enviarStatusFailsafe();
void preencherStatusFailsafe(JsonDocument& doc);
void aplicarFailsafeDoServidor(JsonDocument& doc);
void configurarSwitchAcao();
void amostrarSwitchAcao(void* arg);
void sinalizarSwitchAcao(bool longo);
void processarSwitchAcao();
const char* textoMotivoReinicio(esp_reset_reason_t motivo);
void registrarQuedaWifi(arduino_event_id_t evento, arduino_event_info_t info);
void preencherDiagnostico(JsonDocument& doc);

extern "C" bool verifyRollbackLater() {
  return true;
}

void setup() {
  Serial.begin(115200);
  delay(300);
  Serial.printf("\n--- RemoteIFES IR System Initializing (fw %s) ---\n", FW_VERSAO);
  motivoReinicio = textoMotivoReinicio(esp_reset_reason());
  Serial.printf("Motivo do reinicio: %s\n", motivoReinicio);

  const esp_partition_t* particaoAtual = esp_ota_get_running_partition();
  esp_ota_img_states_t estadoOta;
  if (particaoAtual && esp_ota_get_state_partition(particaoAtual, &estadoOta) == ESP_OK
      && estadoOta == ESP_OTA_IMG_PENDING_VERIFY) {
    otaPendenteValidacao = true;
    otaValidacaoLimite = millis() + OTA_SELFTEST_TIMEOUT_MS;
    Serial.println("Firmware recem-instalado aguardando autovalidacao (rollback automatico se falhar).");
  }

  littleFsOk = LittleFS.begin(!otaPendenteValidacao);
  if (!littleFsOk) {
    Serial.println("Falha ao montar LittleFS.");
  }

  aht10Presente = iniciarAht10();
  if (aht10Presente) {
    Serial.println("Sensor AHT10 encontrado no I2C (0x38).");
  } else {
    iniciarDht();
  }
  irsend.begin();
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);
  pinMode(NETWORK_LED_PIN, OUTPUT);
  escreverLedRede(true);
  configurarSwitchAcao();

  preferences.begin("remoteifes", false);
  apPassword = preferences.isKey("apPass") ? preferences.getString("apPass", AP_PASSWORD_PADRAO) : String(AP_PASSWORD_PADRAO);
  if (apPassword.length() < 8) apPassword = AP_PASSWORD_PADRAO;
  apExigirCredencial = preferences.isKey("apAuth") ? preferences.getBool("apAuth", false) : false;
  String savedSSID = preferences.isKey("ssid") ? preferences.getString("ssid", "") : "";
  String savedPASS = preferences.isKey("pass") ? preferences.getString("pass", "") : "";
  if (preferences.isKey("sala")) preferences.remove("sala");
  if (preferences.isKey("adminHash")) preferences.remove("adminHash");
  salaId = "";
  serverHost = preferences.isKey("host") ? preferences.getString("host", "") : "";
  serverPort = preferences.isKey("porta") ? preferences.getInt("porta", 0) : 0;
  tlsModo = preferences.isKey("tls") ? preferences.getString("tls", "ca") : "ca";
  if (tlsModo != "ca" && tlsModo != "inseguro" && tlsModo != "off") tlsModo = "ca";
  if (tlsModo != "ca") Serial.println("AVISO DE SEGURANCA: transporte sem validacao de certificado foi selecionado explicitamente.");
  deviceId = preferences.isKey("devId") ? preferences.getString("devId", "") : "";
  deviceSecret = preferences.isKey("devSec") ? preferences.getString("devSec", "") : "";
  if (preferences.isKey("role")) preferences.remove("role");

  migrarFailsafeLegado();
  carregarFailsafeCache();
  failsafeLatched = preferences.isKey(FAILSAFE_LATCH_KEY) && preferences.getUChar(FAILSAFE_LATCH_KEY, 0) == 1;
  if (failsafeLatched) {
    lastKnownPower = false;
    powerConhecido = true;
    Serial.println("Failsafe OFF local continua em vigor desde o ultimo acionamento (ate um comando explicito do servidor).");
  }

  if (failsafeConfigurado()) {
    Serial.printf("Failsafe OFF persistido na NVS: %u pulsos a %u Hz (protocolo #%d).\n",
                  (unsigned)failsafePulsosSalvos(), (unsigned)failsafeCarrierHzSalvo(), failsafeProtocolRecordIdSalvo());
  } else {
    Serial.println("Failsafe OFF nao configurado: o servidor envia o RAW ao atribuir um protocolo com failsafe.");
  }

  configurarMalha();

  String motivoMalha;
  WiFi.persistent(false);
  if (meshNoAtivo()) {
    apModeActive = false;
    desligarPontoDeAcessoSeAtivo();
    if (meshIniciar(motivoMalha)) {
      Serial.println("Modo no da malha: sem Wi-Fi de infraestrutura (mantenha o switch pressionado por 5 s para abrir o RemoteIFES-Setup).");
    } else {
      Serial.println("Malha nao iniciou (" + motivoMalha + "); abrindo o portal de configuracao.");
      startAPMode();
    }
  } else if (savedSSID.length() > 0 && configuracaoValida()) {
    Serial.printf("Conectando a rede salva: %s\n", savedSSID.c_str());
    apModeActive = false;
    if (meshGatewayAtivo()) {
      WiFi.mode(WIFI_AP_STA);
    } else {
      WiFi.mode(WIFI_STA);
      desligarPontoDeAcessoSeAtivo();
      WiFi.setSleep(false);
    }
    WiFi.onEvent(registrarQuedaWifi, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
    WiFi.setAutoReconnect(true);
    WiFi.begin(savedSSID.c_str(), savedPASS.c_str());
    Serial.println("Modo operacional: ponto de acesso e portal local desligados (mantenha o switch pressionado por 5 s para abrir o RemoteIFES-Setup).");
    if (meshGatewayAtivo() && !meshIniciar(motivoMalha)) {
      Serial.println("Malha nao iniciou no gateway (" + motivoMalha + "); a operacao direta continua.");
    }
  } else {
    startAPMode();
  }
}

void loop() {
  processarSwitchAcao();
  atualizarBuzzer();
  atualizarLedRede();

  if (apIniciado) {
    dnsServer.processNextRequest();
    server.handleClient();
  }

  if (apModeActive) {
    if (otaPendenteValidacao) verificarValidacaoOta();
    if (reinicioAgendadoEm != 0 && (long)(millis() - reinicioAgendadoEm) >= 0) ESP.restart();
    return;
  }

  if (apTemporarioAte != 0 && (long)(millis() - apTemporarioAte) >= 0) encerrarApTemporario();

  if (meshNoAtivo()) {
    meshProcessar();
    if (meshNoConectado() != canalMalhaAnterior) {
      canalMalhaAnterior = meshNoConectado();
      if (canalMalhaAnterior) {
        enviarInfoDispositivo();
        iniciarAvisoBuzzer();
      }
    }
  } else {
    gerenciarConexaoWifi();
    wsCliente.loop();
    if (meshGatewayAtivo()) {
      meshProcessar();
      escoarMalhaParaServidor();
    }
  }
  atualizarApAutomatico();

  if (otaPendenteValidacao) verificarValidacaoOta();
  if (ofertaOta.pendente) executarOtaPendente();

  if (isCapturing && runtimeMode == RUNTIME_CONFIG_CLONE) {
    handleIRCapture();
  } else if (isCapturing) {
    desligarReceptorIr();
    isCapturing = false;
  }

  unsigned long agora = millis();
  if (aht10MedicaoPendente && aht10MedicaoPronta(agora, aht10MedicaoDisparadaEm, aht10EsperaAtualMs)) {
    concluirMedicaoAht10();
  } else if (!aht10MedicaoPendente && agora - lastSensorRead >= SENSOR_READ_INTERVAL) {
    lastSensorRead = agora;
    atualizarLeituraSensores();
  }

  if (agora - lastTelemetryWs >= TELEMETRY_WS_INTERVAL && canalServidorAberto()) {
    lastTelemetryWs = agora;
    enviarTelemetriaWs();
  }

  if (!meshNoAtivo()) {
    const unsigned long intervaloIdentificacao = salaId.length() > 0 ? IDENTIFICACAO_INTERVAL_MS : IDENTIFICACAO_PENDENTE_INTERVAL_MS;
    if (estadoWifi == WIFI_ESTADO_CONECTADO && estadoWsServidor != WS_ESTADO_CONECTADO && (ultimaIdentificacao == 0 || agora - ultimaIdentificacao >= intervaloIdentificacao)) {
      ultimaIdentificacao = agora;
      identificarSalaNoServidor();
    }

    if (agora - lastHeartbeat >= SERVER_HEARTBEAT_INTERVAL && estadoWifi == WIFI_ESTADO_CONECTADO && estadoWsServidor != WS_ESTADO_CONECTADO) {
      lastHeartbeat = agora;
      sendHeartbeat();
    }
  }

  if (reinicioAgendadoEm != 0 && (long)(agora - reinicioAgendadoEm) >= 0) ESP.restart();
}

bool configuracaoValida() {
  if (meshNoAtivo()) return true;
  return serverHost.length() > 0 && serverPort > 0 && serverPort <= 65535;
}

bool canalServidorAberto() {
  if (meshNoAtivo()) return meshNoConectado();
  return estadoWsServidor == WS_ESTADO_CONECTADO;
}

bool enviarAoServidor(String& payload) {
  if (meshNoAtivo()) return meshNoEnviar(payload);
  if (estadoWsServidor != WS_ESTADO_CONECTADO) return false;
  wsCliente.sendTXT(payload);
  return true;
}

void meshEntregarDoServidor(const uint8_t* dados, size_t tamanho) {
  processarComandoServidor(const_cast<uint8_t*>(dados), tamanho);
}

void escoarMalhaParaServidor() {
  if (!meshGatewayAtivo() || estadoWsServidor != WS_ESTADO_CONECTADO) return;
  String json;
  for (uint8_t i = 0; i < 4 && meshGatewayParaServidor(json); i++) wsCliente.sendTXT(json);
}

void configurarMalha() {
  MeshConfig malha;
  malha.modo = meshModoDeTexto(preferences.isKey("meshModo") ? preferences.getString("meshModo", "direto") : String("direto"));
  malha.meshId = preferences.isKey("meshId") ? preferences.getString("meshId", MESH_ID_PADRAO) : String(MESH_ID_PADRAO);
  if (malha.meshId.length() == 0) malha.meshId = MESH_ID_PADRAO;
  malha.senha = preferences.isKey("meshSenha") ? preferences.getString("meshSenha", "") : String("");
  malha.deviceId = deviceId;
  malha.segredo = deviceSecret;

  String motivo;
  if (meshConfigurar(malha, motivo)) {
    if (malha.modo != MESH_MODO_DIRETO) Serial.printf("Malha configurada no modo %s.\n", meshModoTexto(malha.modo));
    return;
  }
  Serial.println("Malha nao configurada (" + motivo + "); seguindo no modo direto.");
  MeshConfig direto;
  meshConfigurar(direto, motivo);
}

void agendarReinicio(unsigned long esperaMs) {
  reinicioAgendadoEm = millis() + esperaMs;
}

bool comandoPermitidoAgora() {
  unsigned long agora = millis();
  if (lastComandoAceito != 0 && agora - lastComandoAceito < INTERVALO_MINIMO_COMANDO_MS) {
    return false;
  }
  lastComandoAceito = agora;
  return true;
}

const char* modoAtualTexto() {
  if (runtimeMode == RUNTIME_CONFIG_CLONE) return "config_clone";
  if (runtimeMode == RUNTIME_CONFIG_IDLE) return "config_idle";
  return "operation";
}

void gerenciarConexaoWifi() {
  unsigned long agora = millis();

  if (WiFi.status() == WL_CONNECTED) {
    wifiDesconectadoDesde = 0;
    if (!wifiConectadoAnteriormente) {
      Serial.println("Wi-Fi reconectado.");
      Serial.print("IP: ");
      Serial.println(WiFi.localIP());
      ultimaIdentificacao = 0;
      if (apIniciado && !apModeActive) aplicarPontoDeAcesso(true);
    }
    wifiConectadoAnteriormente = true;
    estadoWifi = WIFI_ESTADO_CONECTADO;
    return;
  }

  estadoWifi = WIFI_ESTADO_DESCONECTADO;
  estadoWsServidor = WS_ESTADO_DESCONECTADO;

  if (wifiConectadoAnteriormente) {
    quedasWifi++;
    Serial.printf("Wi-Fi desconectado (motivo %u, ultimo RSSI %d dBm, heap %u). Tentando reconectar...\n",
                  (unsigned)ultimoMotivoWifi, (int)ultimoRssiWifi, (unsigned)ESP.getFreeHeap());
  }
  wifiConectadoAnteriormente = false;
  if (wifiDesconectadoDesde == 0) wifiDesconectadoDesde = agora;

  if (ultimaTentativaReconexao == 0 || agora - ultimaTentativaReconexao >= INTERVALO_RECONEXAO_WIFI_MS) {
    ultimaTentativaReconexao = agora;
    if (deveReemitirConexaoWifi(agora, wifiDesconectadoDesde, INTERVALO_RECONEXAO_WIFI_MS, meshModo() == MESH_MODO_DIRETO)) {
      reemitirConexaoWifi(agora - wifiDesconectadoDesde);
    } else {
      Serial.println("Tentando WiFi.reconnect()...");
      WiFi.reconnect();
    }
  }
}

void reemitirConexaoWifi(unsigned long semAssociacaoMs) {
  const String ssid = preferences.isKey("ssid") ? preferences.getString("ssid", "") : "";
  if (ssid.length() == 0) {
    Serial.println("Tentando WiFi.reconnect()...");
    WiFi.reconnect();
    return;
  }
  const String senha = preferences.isKey("pass") ? preferences.getString("pass", "") : "";
  Serial.printf("Wi-Fi sem associacao ha %lu s: reiniciando a conexao da estacao.\n", semAssociacaoMs / 1000);
  if (apIniciado) {
    WiFi.disconnect(false, false);
  } else {
    WiFi.disconnect(true, false);
    WiFi.mode(WIFI_STA);
  }
  WiFi.begin(ssid.c_str(), senha.c_str());
}

NetworkLedState estadoDaRedeParaLed(unsigned long agora) {
  if (apModeActive) return NETWORK_LED_SEM_REDE;
  if (canalServidorAberto()) return NETWORK_LED_SERVIDOR_CONECTADO;
  if (meshNoAtivo()) return NETWORK_LED_CONECTANDO;
  if (estadoWifi == WIFI_ESTADO_CONECTADO) return NETWORK_LED_SERVIDOR_INDISPONIVEL;
  if (ultimaTentativaReconexao != 0 && agora - ultimaTentativaReconexao < WIFI_TENTATIVA_DURACAO_MS) return NETWORK_LED_CONECTANDO;
  return NETWORK_LED_SEM_REDE;
}

void atualizarLedRede() {
  const unsigned long agora = millis();
  const NetworkLedState novoEstado = estadoDaRedeParaLed(agora);
  if (novoEstado != estadoLedRede) {
    estadoLedRede = novoEstado;
    estadoLedRedeAlteradoEm = agora;
  }
  if (estadoLedRede == NETWORK_LED_SERVIDOR_CONECTADO) {
    escreverLedRede(false);
  } else if (estadoLedRede == NETWORK_LED_SEM_REDE) {
    escreverLedRede(true);
  } else {
    const unsigned long intervalo = estadoLedRede == NETWORK_LED_CONECTANDO ? NETWORK_LED_SHORT_BLINK_MS : NETWORK_LED_LONG_BLINK_MS;
    escreverLedRede(((agora - estadoLedRedeAlteradoEm) / intervalo) % 2 == 0);
  }
}

void escreverLedRede(bool aceso) {
  const int8_t nivel = aceso ? 1 : 0;
  if (nivel == nivelLedRede) return;
  nivelLedRede = nivel;
  digitalWrite(NETWORK_LED_PIN, aceso ? NETWORK_LED_ACTIVE_LEVEL : !NETWORK_LED_ACTIVE_LEVEL);
}

void handleSetup() {
  if (!requisicaoPortalPermitida()) {
    server.send(403, "text/plain", "Portal de configuracao disponivel apenas pela rede RemoteIFES-Setup.");
    return;
  }
  File f = LittleFS.open("/setup.html", "r");
  if (!f) {
    server.send(500, "text/plain", "setup.html ausente no sistema de arquivos");
    return;
  }
  String html = f.readString();
  f.close();
  server.send(200, "text/html", html);
}

void handleSaveSetup() {
  if (!requisicaoPortalPermitida()) {
    server.send(403, "text/plain", "Configuracao permitida apenas pela rede RemoteIFES-Setup.");
    return;
  }
  String newSSID = server.arg("ssid");
  String newPASS = server.arg("pass");
  String newHost = server.arg("host");
  String newPorta = server.arg("porta");
  String newTls = server.arg("tls");
  String newDevId = server.arg("devId");
  String newDevSec = server.arg("devSec");
  String newMeshModo = server.arg("meshModo");
  String newMeshId = server.arg("meshId");
  String newMeshSenha = server.arg("meshSenha");

  if (newMeshModo != "gateway" && newMeshModo != "no") newMeshModo = "direto";
  newMeshId.toLowerCase();
  if (newMeshId.length() == 0) newMeshId = MESH_ID_PADRAO;

  int porta = newPorta.toInt();
  const bool exigeRede = newMeshModo != "no";
  if (exigeRede && (newSSID.length() == 0 || newHost.length() == 0 || porta <= 0 || porta > 65535)) {
    server.send(400, "text/plain", "Preencha todos os campos obrigatorios.");
    return;
  }

  if (newMeshModo != "direto") {
    String segredoAlvo = newDevSec.length() > 0 ? newDevSec : deviceSecret;
    String idAlvo = newDevId.length() > 0 ? newDevId : deviceId;
    if (idAlvo.length() < 4 || segredoAlvo.length() < 20) {
      server.send(400, "text/plain", "Os modos de malha exigem o identificador e o segredo do dispositivo.");
      return;
    }
    if (newMeshSenha.length() == 0) newMeshSenha = preferences.isKey("meshSenha") ? preferences.getString("meshSenha", "") : String("");
    if (newMeshSenha.length() < 8 || newMeshSenha.length() > 63) {
      server.send(400, "text/plain", "A senha da malha deve ter de 8 a 63 caracteres.");
      return;
    }
    bool idValido = newMeshId.length() == 12;
    for (unsigned int i = 0; idValido && i < newMeshId.length(); i++) {
      const char c = newMeshId[i];
      idValido = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    }
    if (!idValido) {
      server.send(400, "text/plain", "O identificador da malha deve ter 12 digitos hexadecimais.");
      return;
    }
  }

  if (newTls != "ca" && newTls != "inseguro" && newTls != "off") newTls = "ca";
  if (newTls != "ca") Serial.println("AVISO DE SEGURANCA: salvando modo de transporte apenas para desenvolvimento ou LAN confiavel.");

  if ((newDevId.length() == 0) != (newDevSec.length() == 0)) {
    server.send(400, "text/plain", "Informe o identificador e o segredo do dispositivo juntos.");
    return;
  }

  if (exigeRede) {
    preferences.putString("ssid", newSSID);
    preferences.putString("pass", newPASS);
    preferences.putString("host", newHost);
    preferences.putInt("porta", porta);
  }
  preferences.putString("tls", newTls);
  if (newDevId.length() > 0) {
    preferences.putString("devId", newDevId);
    preferences.putString("devSec", newDevSec);
  }
  preferences.putString("meshModo", newMeshModo);
  if (newMeshModo == "direto") {
    if (preferences.isKey("meshSenha")) preferences.remove("meshSenha");
  } else {
    preferences.putString("meshId", newMeshId);
    preferences.putString("meshSenha", newMeshSenha);
  }

  File f = LittleFS.open("/restart.html", "r");
  String response = f ? f.readString() : String("Credenciais salvas. Reiniciando...");
  if (f) f.close();
  response.replace("{{ssid}}", escaparHtml(exigeRede ? newSSID : String("malha RemoteIFES")));

  server.send(200, "text/html", response);
  agendarReinicio(1500);
}

bool requisicaoPortalPermitida() {
  if (!apIniciado) return false;
  return server.client().localIP() == WiFi.softAPIP();
}

String escaparHtml(const String& valor) {
  String saida = valor;
  saida.replace("&", "&amp;");
  saida.replace("<", "&lt;");
  saida.replace(">", "&gt;");
  saida.replace("\"", "&quot;");
  saida.replace("'", "&#39;");
  return saida;
}

IPAddress enderecoDoPontoDeAcesso(bool manterSta) {
  const IPAddress sta = WiFi.localIP();
  const bool mesmaSubrede = manterSta && sta[0] == 192 && sta[1] == 168 && sta[2] == 4;
  return IPAddress(192, 168, mesmaSubrede ? 5 : 4, 1);
}

void aplicarPontoDeAcesso(bool manterSta) {
  String senhaAlvo = apExigirCredencial ? apPassword : String("");
  IPAddress apIP = enderecoDoPontoDeAcesso(manterSta);
  if (apIniciado && senhaAlvo == apPasswordAtiva && WiFi.softAPIP() == apIP) return;

  WiFi.mode(manterSta ? WIFI_AP_STA : WIFI_AP);
  WiFi.softAPConfig(apIP, apIP, IPAddress(255, 255, 255, 0));
  if (!WiFi.softAP("RemoteIFES-Setup", senhaAlvo.length() > 0 ? senhaAlvo.c_str() : NULL)) {
    Serial.println("Falha ao abrir o ponto de acesso 'RemoteIFES-Setup'.");
    return;
  }

  if (apIniciado) dnsServer.stop();
  dnsServer.start(53, "*", apIP);
  apIniciado = true;
  apPasswordAtiva = senhaAlvo;
  if (senhaAlvo.length() > 0) {
    Serial.println("Ponto de acesso 'RemoteIFES-Setup' ativo com senha: " + senhaAlvo);
  } else {
    Serial.println("Ponto de acesso 'RemoteIFES-Setup' ativo sem senha (politica do servidor).");
  }
  Serial.println("Portal de configuracao em " + WiFi.softAPIP().toString() + " (somente enquanto o ponto de acesso estiver ativo).");
}

void aplicarPoliticaApDoServidor(JsonDocument& doc) {
  bool exigir = doc["exigirCredencial"] | false;
  String senha = doc["senha"] | "";
  bool mudou = false;

  if (senha.length() >= 8 && senha != apPassword) {
    apPassword = senha;
    preferences.putString("apPass", apPassword);
    mudou = true;
  }
  if (exigir != apExigirCredencial) {
    apExigirCredencial = exigir;
    preferences.putBool("apAuth", apExigirCredencial);
    mudou = true;
  }
  if (!mudou) return;

  reportComando("config_ap", apExigirCredencial ? "com_credencial" : "aberto");
  if (apIniciado) aplicarPontoDeAcesso(!apModeActive);
}

void registrarPortal() {
  if (portalRegistrado) return;
  portalRegistrado = true;
  server.on("/", handleSetup);
  server.on("/save", HTTP_POST, handleSaveSetup);
  server.onNotFound([]() {
    handleSetup();
  });
}

void desligarPontoDeAcessoSeAtivo() {
  if (WiFi.getMode() & WIFI_MODE_AP) WiFi.softAPdisconnect(true);
}

void startAPMode() {
  apModeActive = true;
  apTemporarioAte = 0;
  aplicarPontoDeAcesso(false);
  registrarPortal();
  server.begin();
  Serial.println("Ponto de Acesso 'RemoteIFES-Setup' ativo no IP: " + WiFi.softAPIP().toString());
}

void abrirApTemporario() {
  if (apModeActive) return;
  bool jaAberto = apIniciado;
  apAberturaAutomatica = false;
  apTemporarioAte = millis() + AP_TEMPORARIO_TIMEOUT_MS;
  if (jaAberto) {
    Serial.println("Switch: janela do RemoteIFES-Setup prorrogada.");
    return;
  }
  aplicarPontoDeAcesso(true);
  registrarPortal();
  server.begin();
  reportComando("setup_ap", "aberto_pelo_switch");
  Serial.println("Switch: RemoteIFES-Setup aberto temporariamente em " + WiFi.softAPIP().toString() + "; a operacao continua pela rede.");
}

void encerrarApTemporario() {
  apTemporarioAte = 0;
  if (!apIniciado || apModeActive) return;
  if (meshModo() == MESH_MODO_DIRETO && servidorIndisponivelAlemDaCarencia()) {
    apAberturaAutomatica = true;
    Serial.println("Janela do RemoteIFES-Setup encerrada sem conexao com o servidor: o ponto de acesso continua aberto.");
    return;
  }
  apAberturaAutomatica = false;
  server.stop();
  dnsServer.stop();
  if (meshModo() != MESH_MODO_DIRETO) {
    reportComando("setup_ap", "encerrado");
    Serial.println("RemoteIFES-Setup encerrado; reiniciando para restabelecer a malha.");
    agendarReinicio(1000);
    return;
  }
  WiFi.softAPdisconnect(true);
  WiFi.mode(WIFI_STA);
  apIniciado = false;
  apPasswordAtiva = "";
  reportComando("setup_ap", "encerrado");
  Serial.println("RemoteIFES-Setup encerrado; operacao normal sem ponto de acesso.");
}

bool servidorIndisponivelAlemDaCarencia() {
  return servidorIndisponivelDesde != 0 && millis() - servidorIndisponivelDesde >= AP_AUTOMATICO_CARENCIA_MS;
}

void atualizarApAutomatico() {
  const unsigned long agora = millis();
  if (canalServidorAberto()) {
    servidorIndisponivelDesde = 0;
    if (apAberturaAutomatica) {
      Serial.println("Conexao com o servidor restabelecida: encerrando o RemoteIFES-Setup aberto automaticamente.");
      encerrarApTemporario();
    }
    return;
  }
  if (servidorIndisponivelDesde == 0) servidorIndisponivelDesde = agora;
  if (apIniciado || !servidorIndisponivelAlemDaCarencia()) return;
  aplicarPontoDeAcesso(true);
  if (!apIniciado) {
    servidorIndisponivelDesde = agora;
    return;
  }
  registrarPortal();
  server.begin();
  apAberturaAutomatica = true;
  if (meshModo() != MESH_MODO_DIRETO) apTemporarioAte = agora + AP_TEMPORARIO_TIMEOUT_MS;
  Serial.println("Sem conexao com o servidor: RemoteIFES-Setup aberto automaticamente em " + WiFi.softAPIP().toString() + "; a placa continua tentando conectar.");
}

void conectarWsServidor() {
  if (WiFi.status() != WL_CONNECTED || salaId.length() == 0) return;
  if (wsConfigurado && salaWsConfigurada == salaId && !credencialAlterada) return;
  if (wsConfigurado) wsCliente.disconnect();
  credencialAlterada = false;
  String headers = "X-Device-Sala: " + salaId + "\r\nX-Device-Mac: " + WiFi.macAddress();
  if (deviceId.length() > 0 && deviceSecret.length() > 0) {
    headers += "\r\nX-Device-Id: " + deviceId + "\r\nX-Device-Secret: " + deviceSecret;
  }
  wsCliente.setExtraHeaders(headers.c_str());
  wsCliente.onEvent(handleWsServidorEvent);
  wsCliente.setReconnectInterval(WS_RECONNECT_INTERVAL_MS);

  if (tlsModo == "off") {
    wsCliente.begin(serverHost.c_str(), serverPort, DEVICE_WS_PATH);
  } else if (tlsModo == "ca") {
    wsCliente.beginSslWithCA(serverHost.c_str(), serverPort, DEVICE_WS_PATH, ISRG_ROOT_X1);
  } else {
    wsCliente.beginSSL(serverHost.c_str(), serverPort, DEVICE_WS_PATH);
  }
  wsConfigurado = true;
  salaWsConfigurada = salaId;
}

void handleWsServidorEvent(WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case WStype_DISCONNECTED:
      if (estadoWsServidor == WS_ESTADO_CONECTADO) {
        quedasWs++;
        Serial.printf("WS servidor: desconectado. Sessao de %lu s; Wi-Fi %s, ultimo RSSI %d dBm, heap %u.\n",
                      (millis() - wsConectadoEm) / 1000, WiFi.status() == WL_CONNECTED ? "conectado" : "desconectado",
                      (int)ultimoRssiWifi, (unsigned)ESP.getFreeHeap());
      } else {
        Serial.println("WS servidor: desconectado.");
      }
      estadoWsServidor = WS_ESTADO_DESCONECTADO;
      break;
    case WStype_CONNECTED:
      estadoWsServidor = WS_ESTADO_CONECTADO;
      wsConectadoEm = millis();
      Serial.println("WS servidor: conectado.");
      enviarInfoDispositivo();
      iniciarAvisoBuzzer();
      break;
    case WStype_TEXT:
      processarComandoServidor(payload, length);
      break;
    default:
      break;
  }
}

void processarComandoServidor(uint8_t* payload, size_t length) {
  JsonDocument doc;
  DeserializationError erro = deserializeJson(doc, payload, length);
  if (erro) return;

  const char* tipo = doc["tipo"] | "";

  if (meshGatewayAtivo() && (strcmp(tipo, "mesh") == 0 || strcmp(tipo, "mesh_recusado") == 0)) {
    meshGatewayDoServidor(doc);
    return;
  }

  if (strcmp(tipo, "device_role") == 0) {
    aplicarPapelDoServidor(doc);
  } else if (strcmp(tipo, "enter_clone") == 0) {
    if (!moduloClonador()) {
      Serial.println("enter_clone ignorado: o servidor nao definiu esta ESP32 como clonadora.");
      return;
    }
    entrarModoClone();
  } else if (strcmp(tipo, "enter_config") == 0) {
    runtimeMode = RUNTIME_CONFIG_IDLE;
    enviarModoAlterado();
    reportComando("entrar_config", "");
    Serial.println("Modo CONFIG ativado.");
  } else if (strcmp(tipo, "exit_operation") == 0) {
    if (isCapturing) {
      desligarReceptorIr();
      isCapturing = false;
    }
    runtimeMode = RUNTIME_OPERATION;
    enviarModoAlterado();
    reportComando("sair_operacao", "");
    Serial.println("Modo OPERATION restaurado.");
  } else if (strcmp(tipo, "set_mode") == 0) {
    String modo = doc["modo"] | "";
    if (runtimeMode != RUNTIME_OPERATION) {
      if (modo == "clone" && moduloClonador()) {
        runtimeMode = RUNTIME_CONFIG_CLONE;
      } else if (modo == "idle") {
        runtimeMode = RUNTIME_CONFIG_IDLE;
        if (isCapturing) {
          desligarReceptorIr();
          isCapturing = false;
        }
      }
      enviarModoAlterado();
      reportComando("modo", modo);
    }
  } else if (strcmp(tipo, "start_capture") == 0) {
    if (moduloClonador() && runtimeMode == RUNTIME_CONFIG_CLONE) {
      ligarReceptorIr();
      isCapturing = true;
      reportComando("captura_ir", "iniciada");
      Serial.println("Receptor IR ativo.");
    } else {
      Serial.println("start_capture ignorado: somente a clonadora em modo clone recebe IR.");
    }
  } else if (strcmp(tipo, "stop_capture") == 0) {
    desligarReceptorIr();
    isCapturing = false;
    reportComando("captura_ir", "parada");
  } else if (strcmp(tipo, "send_raw") == 0) {
    JsonArray rawArr = doc["raw"].as<JsonArray>();
    uint16_t carrierHz = doc["carrierHz"] | 38000;

    if (rawArr.isNull() || rawArr.size() < 1 || rawArr.size() > MAX_RAW_IR_ENTRIES) {
      reportComando("controle_raw", "rejeitado_tamanho");
      return;
    }
    if (!comandoPermitidoAgora()) return;
    uint16_t count = (uint16_t)rawArr.size();
    uint16_t* rawData = new (std::nothrow) uint16_t[count];
    if (!rawData) {
      reportComando("controle_raw", "rejeitado_memoria");
      return;
    }
    uint16_t i = 0;
    for (JsonVariant v : rawArr) {
      if (i >= count) break;
      rawData[i++] = v.as<uint16_t>();
    }
    if (!duracaoRawAceitavel(rawData, i)) {
      delete[] rawData;
      reportComando("controle_raw", "rejeitado_duracao");
      return;
    }

    if (isCapturing) pausarReceptorIr();
    sendRawIR(rawData, i, carrierHz / 1000);
    delete[] rawData;
    definirFailsafeLatch(false);
    versaoEstadoConhecida = false;

    ultimoComando = UltimoComandoIR();
    ultimoComando.valido = true;
    ultimoComando.tipo = "raw";
    ultimoComando.timestampMs = millis();

    reportComando("controle_raw", "carrier_hz=" + String(carrierHz));
    if (isCapturing) retomarReceptorIr();
  } else if (strcmp(tipo, "send_known_state") == 0) {
    int protocolo = doc["protocol"] | -1;
    float temp = doc["temp"] | 24.0;
    bool power = doc["power"] | false;
    bool turbo = doc["turbo"] | false;
    bool swing = doc["swing"] | true;
    bool restauracao = doc["restauracao"] | false;
    String fan = doc["fan"] | "";

    if (protocolo >= 0) {
      if (doc["versao"].is<uint32_t>()) {
        ultimaVersaoRecebida = doc["versao"].as<uint32_t>();
        versaoRecebidaConhecida = true;
      }
      if (restauracao && !failsafeLatched) {
        Serial.println("Sincronizacao do servidor recebida sem transmissao IR.");
        return;
      }
      if (doc["versao"].is<uint32_t>()) {
        ultimaVersaoEstado = doc["versao"].as<uint32_t>();
        versaoEstadoConhecida = true;
      } else {
        versaoEstadoConhecida = false;
      }
      if (restauracao && failsafeLatched) {
        reportComando("controle_nativo", "ignorado_failsafe_latch");
        enviarStatusFailsafe();
        return;
      }
      if (isCapturing) pausarReceptorIr();
      sendKnownACState((decode_type_t)protocolo, temp, power, turbo, fan, swing);
      lastKnownPower = power;
      powerConhecido = true;
      definirFailsafeLatch(false);

      ultimoComando = UltimoComandoIR();
      ultimoComando.valido = true;
      ultimoComando.tipo = "known_state";
      ultimoComando.protocolo = protocolo;
      ultimoComando.temp = temp;
      ultimoComando.power = power;
      ultimoComando.turbo = turbo;
      ultimoComando.swing = swing;
      ultimoComando.fan = fan;
      ultimoComando.timestampMs = millis();

      reportComando("controle_nativo", "protocolo=" + String(protocolo) + ";temp=" + String(temp, 1) + ";power=" + String(power ? "on" : "off") + ";turbo=" + String(turbo ? "on" : "off") + (fan.length() ? (";fan=" + fan) : ""));
      lastTelemetryWs = millis();
      enviarTelemetriaWs();
      if (isCapturing) retomarReceptorIr();
    }
  } else if (strcmp(tipo, "failsafe_raw_set") == 0) {
    aplicarFailsafeDoServidor(doc);
  } else if (strcmp(tipo, "failsafe_raw_clear") == 0) {
    if (failsafeConfigurado()) {
      limparFailsafeRaw();
      reportComando("failsafe_off", "removido");
    }
    enviarStatusFailsafe();
  } else if (strcmp(tipo, "reset_wifi") == 0) {
    reportComando("reset_wifi", "");
    preferences.remove("ssid");
    preferences.remove("pass");
    preferences.remove("host");
    preferences.remove("porta");
    preferences.remove("tls");
    agendarReinicio(500);
  } else if (strcmp(tipo, "ota_oferta") == 0) {
    iniciarOtaOferta(doc);
  } else if (strcmp(tipo, "ota_validacao_ok") == 0) {
    concluirEvidenciaOta(doc);
  } else if (strcmp(tipo, "credencial_provisionar") == 0 || strcmp(tipo, "credencial_rotacionar") == 0) {
    aplicarCredencial(doc);
  } else if (strcmp(tipo, "config_ap") == 0) {
    aplicarPoliticaApDoServidor(doc);
  }
}

bool gravarChaveNvsVerificada(const char* chave, const String& valor) {
  if (preferences.putString(chave, valor) != valor.length()) return false;
  return preferences.getString(chave, "") == valor;
}

void restaurarChaveNvs(const char* chave, const String& valor) {
  if (valor.length() > 0) preferences.putString(chave, valor);
  else if (preferences.isKey(chave)) preferences.remove(chave);
}

void aplicarCredencial(JsonDocument& doc) {
  String novoId = doc["deviceId"] | "";
  String novoSegredo = doc["segredo"] | "";
  if (novoId.length() < 4 || novoSegredo.length() < 20) return;
  if (novoId == deviceId && novoSegredo == deviceSecret) return;

  String idAnterior = preferences.getString("devId", "");
  String segredoAnterior = preferences.getString("devSec", "");
  bool gravado = gravarChaveNvsVerificada("devId", novoId) && gravarChaveNvsVerificada("devSec", novoSegredo);
  if (!gravado) {
    restaurarChaveNvs("devId", idAnterior);
    restaurarChaveNvs("devSec", segredoAnterior);
    reportComando("credencial", "falha_nvs");
    Serial.println("Credencial de dispositivo NAO gravada na NVS; a credencial atual continua em uso.");
    return;
  }
  deviceId = novoId;
  deviceSecret = novoSegredo;
  credencialAlterada = true;
  reportComando("credencial", "aplicada");
  Serial.println("Credencial de dispositivo gravada e verificada na NVS; reconectando ao servidor.");
  conectarWsServidor();
}

void enviarModoAlterado() {
  JsonDocument doc;
  doc["tipo"] = "modo_alterado";
  doc["modo"] = modoAtualTexto();
  String saida;
  serializeJson(doc, saida);
  enviarAoServidor(saida);
}

void enviarInfoDispositivo() {
  JsonDocument doc;
  doc["tipo"] = "info";
  doc["fw"] = FW_VERSAO;
  doc["otaValidacao"] = true;
  if (meshGatewayAtivo()) doc["gateway"] = true;
  meshNoDiagnostico(doc);
  preencherStatusFailsafe(doc);
  preencherVersaoEstado(doc);
  if (!meshNoAtivo()) preencherDiagnostico(doc);
  if (powerConhecido) doc["ligado"] = lastKnownPower;
  String saida;
  serializeJson(doc, saida);
  enviarAoServidor(saida);
  if (!otaPendenteValidacao) reportarOtaValidado();
}

void preencherDiagnostico(JsonDocument& doc) {
  JsonObject diag = doc["diagnostico"].to<JsonObject>();
  diag["reinicio"] = motivoReinicio;
  diag["uptimeS"] = (uint32_t)(esp_timer_get_time() / 1000000ULL);
  diag["heapLivre"] = ESP.getFreeHeap();
  diag["heapMinimo"] = ESP.getMinFreeHeap();
  diag["heapMaiorBloco"] = ESP.getMaxAllocHeap();
  diag["quedasWifi"] = quedasWifi;
  diag["motivoWifi"] = (uint8_t)ultimoMotivoWifi;
  diag["quedasWs"] = quedasWs;
}

const char* textoMotivoReinicio(esp_reset_reason_t motivo) {
  switch (motivo) {
    case ESP_RST_POWERON: return "energia";
    case ESP_RST_EXT: return "pino_externo";
    case ESP_RST_SW: return "software";
    case ESP_RST_PANIC: return "panico";
    case ESP_RST_INT_WDT: return "watchdog_interrupcao";
    case ESP_RST_TASK_WDT: return "watchdog_tarefa";
    case ESP_RST_WDT: return "watchdog";
    case ESP_RST_DEEPSLEEP: return "deep_sleep";
    case ESP_RST_BROWNOUT: return "brownout";
    case ESP_RST_SDIO: return "sdio";
    default: return "desconhecido";
  }
}

void registrarQuedaWifi(arduino_event_id_t, arduino_event_info_t info) {
  ultimoMotivoWifi = info.wifi_sta_disconnected.reason;
}

void preencherVersaoEstado(JsonDocument& doc) {
  if (failsafeLatched && versaoRecebidaConhecida) doc["versao"] = ultimaVersaoRecebida;
  else if (versaoEstadoConhecida) doc["versao"] = ultimaVersaoEstado;
}

void reportarOtaValidado() {
  if (otaAutovalidacaoFalhou) return;
  if (!canalServidorAberto()) return;
  if (!preferences.isKey(OTA_TENTATIVA_KEY)) return;
  if (otaValidadoEnvios >= OTA_VALIDADO_MAX_ENVIOS) return;
  otaValidadoEnvios++;
  JsonDocument doc;
  doc["tipo"] = "ota_validado";
  doc["tentativa"] = preferences.getString(OTA_TENTATIVA_KEY, "");
  doc["sha256"] = preferences.getString(OTA_SHA_KEY, "");
  doc["versao"] = FW_VERSAO;
  String payload;
  serializeJson(doc, payload);
  enviarAoServidor(payload);
}

void concluirEvidenciaOta(JsonDocument& doc) {
  String tentativa = doc["tentativa"] | "";
  if (!preferences.isKey(OTA_TENTATIVA_KEY)) return;
  if (tentativa.length() > 0 && tentativa != preferences.getString(OTA_TENTATIVA_KEY, "")) return;
  preferences.remove(OTA_TENTATIVA_KEY);
  if (preferences.isKey(OTA_SHA_KEY)) preferences.remove(OTA_SHA_KEY);
  Serial.println("OTA: validacao de boot confirmada pelo servidor.");
}

void enviarTelemetriaWs() {
  JsonDocument doc;
  doc["tipo"] = "telemetria";
  ultimoRssiWifi = (int8_t)WiFi.RSSI();
  doc["rssi"] = ultimoRssiWifi;
  doc["modo"] = modoAtualTexto();
  doc["fw"] = FW_VERSAO;
  meshNoDiagnostico(doc);
  preencherStatusFailsafe(doc);
  preencherVersaoEstado(doc);
  if (powerConhecido) doc["ligado"] = lastKnownPower;

  if (!isnan(ultimaLeituraTemp)) doc["temp"] = ultimaLeituraTemp;
  if (!isnan(ultimaLeituraHum)) doc["hum"] = ultimaLeituraHum;
  doc["sensor"] = sensorAtualTexto();

  if (ultimoComando.valido) {
    JsonObject uc = doc["ultimoComando"].to<JsonObject>();
    uc["tipo"] = ultimoComando.tipo;
    if (ultimoComando.tipo == "known_state") {
      uc["protocol"] = ultimoComando.protocolo;
      uc["temp"] = ultimoComando.temp;
      uc["power"] = ultimoComando.power;
      uc["turbo"] = ultimoComando.turbo;
      uc["swing"] = ultimoComando.swing;
      if (ultimoComando.fan.length()) uc["fan"] = ultimoComando.fan;
    }
    uc["haQuantoTempoMs"] = millis() - ultimoComando.timestampMs;
  }

  String saida;
  serializeJson(doc, saida);
  enviarAoServidor(saida);
}

void handleIRCapture() {
  if (!moduloClonador()) return;
  if (!irrecv.decode(&results)) return;

  String protocolName = typeToString(results.decode_type);
  String hexValue = resultToHexidecimal(&results);
  bool isKnownAC = universalAC.isProtocolSupported(results.decode_type);
  if (!isKnownAC) {
    reportComando("sinal_ignorado", "protocolo=" + protocolName + ";hex=" + hexValue);
    if (isCapturing && runtimeMode == RUNTIME_CONFIG_CLONE) irrecv.resume();
    return;
  }

  uint16_t length = 0;
  for (uint16_t i = 1; i < results.rawlen; i++) {
    uint32_t usecs = results.rawbuf[i] * kRawTick;
    while (usecs > UINT16_MAX) {
      length += 2;
      usecs -= UINT16_MAX;
    }
    length++;
  }
  uint16_t* rawArray = new (std::nothrow) uint16_t[length];
  if (!rawArray) {
    descartarCapturaSemMemoria(protocolName);
    return;
  }
  uint16_t pos = 0;
  for (uint16_t i = 1; i < results.rawlen; i++) {
    uint32_t usecs = results.rawbuf[i] * kRawTick;
    while (usecs > UINT16_MAX) {
      rawArray[pos++] = UINT16_MAX;
      rawArray[pos++] = 0;
      usecs -= UINT16_MAX;
    }
    rawArray[pos++] = usecs;
  }

  JsonDocument doc;
  doc["tipo"] = "captura";
  doc["isKnown"] = isKnownAC;
  doc["protocolId"] = (int)results.decode_type;
  doc["protocol"] = protocolName;
  doc["hex"] = hexValue;
  doc["carrierHz"] = 38000;
  JsonArray raw = doc["raw"].to<JsonArray>();
  for (uint16_t i = 0; i < length; i++) raw.add(rawArray[i]);
  delete[] rawArray;

  String saida;
  if (doc.overflowed() || serializeJson(doc, saida) != measureJson(doc)) {
    descartarCapturaSemMemoria(protocolName);
    return;
  }
  enviarAoServidor(saida);

  reportComando("sinal_capturado", "protocolo=" + protocolName + ";nativo=" + String(isKnownAC ? "sim" : "nao") + ";hex=" + hexValue);

  if (isCapturing && runtimeMode == RUNTIME_CONFIG_CLONE) irrecv.resume();
}

void descartarCapturaSemMemoria(const String& protocolName) {
  reportComando("sinal_ignorado", "protocolo=" + protocolName + ";memoria_insuficiente");
  if (isCapturing && runtimeMode == RUNTIME_CONFIG_CLONE) irrecv.resume();
}

void ligarReceptorIr() {
  if (receptorIrLigado) return;
  irrecv.enableIRIn();
  receptorIrLigado = true;
}

void desligarReceptorIr() {
  if (!receptorIrLigado) return;
  irrecv.pause();
  irrecv.disableIRIn();
  receptorIrLigado = false;
}

void pausarReceptorIr() {
  if (receptorIrLigado) irrecv.pause();
}

void retomarReceptorIr() {
  if (receptorIrLigado) irrecv.resume();
}

bool moduloClonador() {
  return deviceRole == DEVICE_ROLE_CLONER;
}

void aplicarPapelDoServidor(JsonDocument& doc) {
  String novoPapel = doc["role"] | DEVICE_ROLE_TRANSMITTER;
  deviceRole = novoPapel == DEVICE_ROLE_CLONER ? DEVICE_ROLE_CLONER : DEVICE_ROLE_TRANSMITTER;
  if (!moduloClonador() && runtimeMode == RUNTIME_CONFIG_CLONE) sairModoClone();
  Serial.println("Papel definido pelo servidor: " + deviceRole);
}

void entrarModoClone() {
  runtimeMode = RUNTIME_CONFIG_CLONE;
  ligarReceptorIr();
  isCapturing = true;
  enviarModoAlterado();
  reportComando("modo_clone", "ativo");
  Serial.println("Modo clone ativado: receptor IR em captura continua.");
}

void sairModoClone() {
  if (isCapturing) {
    desligarReceptorIr();
    isCapturing = false;
  }
  runtimeMode = RUNTIME_OPERATION;
  enviarModoAlterado();
  reportComando("modo_clone", "encerrado");
  Serial.println("Modo clone encerrado: operacao normal restaurada.");
}

void iniciarAvisoBuzzer() {
  digitalWrite(BUZZER_PIN, HIGH);
  buzzerDesligarEm = millis() + BUZZER_MIN_MS;
}

void avisarAntesDoIr() {
  iniciarAvisoBuzzer();
  const unsigned long inicio = micros();
  while (micros() - inicio < BUZZER_ANTECEDENCIA_IR_MS * 1000UL) delay(1);
}

void atualizarBuzzer() {
  if (buzzerDesligarEm == 0) return;
  if ((long)(millis() - buzzerDesligarEm) >= 0) {
    digitalWrite(BUZZER_PIN, LOW);
    buzzerDesligarEm = 0;
  }
}

bool failsafeConfigurado() {
  return failsafeCache.valido;
}

uint16_t failsafePulsosSalvos() {
  return failsafeCache.valido ? failsafeCache.length : 0;
}

uint32_t failsafeCarrierHzSalvo() {
  return failsafeCache.valido ? failsafeCache.carrierHz : 0;
}

int failsafeProtocolRecordIdSalvo() {
  return failsafeCache.valido ? failsafeCache.protocolRecordId : -1;
}

uint32_t crcRegistroFailsafe(const FailsafeRecordHeader& cabecalho, const uint16_t* rawData) {
  FailsafeRecordHeader semCrc = cabecalho;
  semCrc.crc32 = 0;
  uint32_t crc = crc32_le(0, (const uint8_t*)&semCrc, sizeof(semCrc));
  return crc32_le(crc, (const uint8_t*)rawData, (size_t)cabecalho.length * sizeof(uint16_t));
}

bool lerRegistroFailsafe(FailsafeRecordHeader& cabecalho, uint16_t* rawData, uint16_t capacidade) {
  if (!preferences.isKey(FAILSAFE_REC_KEY)) return false;
  size_t total = preferences.getBytesLength(FAILSAFE_REC_KEY);
  if (total < sizeof(FailsafeRecordHeader) || total > sizeof(FailsafeRecordHeader) + (size_t)MAX_RAW_IR_ENTRIES * sizeof(uint16_t)) return false;
  uint8_t* bruto = (uint8_t*)malloc(total);
  if (!bruto) return false;
  bool ok = false;
  if (preferences.getBytes(FAILSAFE_REC_KEY, bruto, total) == total) {
    memcpy(&cabecalho, bruto, sizeof(FailsafeRecordHeader));
    size_t esperado = sizeof(FailsafeRecordHeader) + (size_t)cabecalho.length * sizeof(uint16_t);
    if (cabecalho.magic == FAILSAFE_REC_MAGIC && cabecalho.versao == FAILSAFE_REC_VERSAO
        && cabecalho.length >= 1 && cabecalho.length <= MAX_RAW_IR_ENTRIES && esperado == total
        && cabecalho.carrierHz >= FAILSAFE_CARRIER_MIN_HZ && cabecalho.carrierHz <= FAILSAFE_CARRIER_MAX_HZ) {
      const uint16_t* dados = (const uint16_t*)(bruto + sizeof(FailsafeRecordHeader));
      if (crcRegistroFailsafe(cabecalho, dados) == cabecalho.crc32) {
        ok = true;
        if (rawData && capacidade >= cabecalho.length) memcpy(rawData, dados, (size_t)cabecalho.length * sizeof(uint16_t));
      }
    }
  }
  free(bruto);
  return ok;
}

void carregarFailsafeCache() {
  FailsafeRecordHeader cabecalho;
  failsafeCache = FailsafeCache();
  if (!lerRegistroFailsafe(cabecalho, NULL, 0)) {
    if (preferences.isKey(FAILSAFE_REC_KEY)) {
      Serial.println("Registro de failsafe invalido na NVS (CRC/formato); ignorado ate o servidor reenviar.");
    }
    return;
  }
  failsafeCache.valido = true;
  failsafeCache.length = cabecalho.length;
  failsafeCache.carrierHz = cabecalho.carrierHz;
  failsafeCache.protocolRecordId = cabecalho.protocolRecordId;
}

void migrarFailsafeLegado() {
  bool temLegado = preferences.isKey("fsLen") || preferences.isKey("fsRaw") || preferences.isKey("fsHz") || preferences.isKey("fsProto");
  if (!temLegado) return;
  if (!preferences.isKey(FAILSAFE_REC_KEY) && preferences.isKey("fsLen") && preferences.isKey("fsRaw")) {
    uint16_t length = preferences.getUShort("fsLen", 0);
    size_t bytes = (size_t)length * sizeof(uint16_t);
    if (length >= 1 && length <= MAX_RAW_IR_ENTRIES && preferences.getBytesLength("fsRaw") == bytes) {
      uint16_t* rawData = new (std::nothrow) uint16_t[length];
      if (rawData && preferences.getBytes("fsRaw", rawData, bytes) == bytes) {
        uint32_t hz = preferences.getUInt("fsHz", 38000);
        if (hz < FAILSAFE_CARRIER_MIN_HZ || hz > FAILSAFE_CARRIER_MAX_HZ) hz = 38000;
        if (salvarFailsafeRaw(rawData, length, hz, preferences.getInt("fsProto", -1))) {
          Serial.println("Failsafe OFF legado migrado para o registro unico da NVS.");
        }
      }
      delete[] rawData;
    }
  }
  if (preferences.isKey(FAILSAFE_REC_KEY)) {
    preferences.remove("fsRaw");
    preferences.remove("fsLen");
    preferences.remove("fsHz");
    preferences.remove("fsProto");
  }
}

bool duracaoRawAceitavel(const uint16_t* rawData, uint16_t length) {
  uint32_t total = 0;
  for (uint16_t i = 0; i < length; i++) {
    total += rawData[i];
    if (total > MAX_RAW_IR_DURACAO_US) return false;
  }
  return true;
}

void definirFailsafeLatch(bool ativo) {
  if (failsafeLatched == ativo) return;
  failsafeLatched = ativo;
  if (ativo) preferences.putUChar(FAILSAFE_LATCH_KEY, 1);
  else if (preferences.isKey(FAILSAFE_LATCH_KEY)) preferences.remove(FAILSAFE_LATCH_KEY);
}

bool failsafeIgualAoSalvo(const uint16_t* rawData, uint16_t length, uint32_t carrierHz, int protocolRecordId) {
  if (!failsafeConfigurado()) return false;
  if (failsafePulsosSalvos() != length || failsafeCarrierHzSalvo() != carrierHz || failsafeProtocolRecordIdSalvo() != protocolRecordId) return false;
  uint16_t* salvo = new (std::nothrow) uint16_t[length];
  if (!salvo) return false;
  FailsafeRecordHeader cabecalho;
  bool igual = lerRegistroFailsafe(cabecalho, salvo, length) && cabecalho.length == length
    && memcmp(salvo, rawData, (size_t)length * sizeof(uint16_t)) == 0;
  delete[] salvo;
  return igual;
}

bool salvarFailsafeRaw(const uint16_t* rawData, uint16_t length, uint32_t carrierHz, int protocolRecordId) {
  if (!rawData || length < 1 || length > MAX_RAW_IR_ENTRIES || carrierHz < FAILSAFE_CARRIER_MIN_HZ || carrierHz > FAILSAFE_CARRIER_MAX_HZ) return false;
  if (!duracaoRawAceitavel(rawData, length)) return false;
  size_t bytesRaw = (size_t)length * sizeof(uint16_t);
  size_t total = sizeof(FailsafeRecordHeader) + bytesRaw;
  uint8_t* bruto = (uint8_t*)malloc(total);
  if (!bruto) return false;
  FailsafeRecordHeader cabecalho;
  cabecalho.magic = FAILSAFE_REC_MAGIC;
  cabecalho.versao = FAILSAFE_REC_VERSAO;
  cabecalho.length = length;
  cabecalho.carrierHz = carrierHz;
  cabecalho.protocolRecordId = protocolRecordId;
  cabecalho.crc32 = 0;
  cabecalho.crc32 = crcRegistroFailsafe(cabecalho, rawData);
  memcpy(bruto, &cabecalho, sizeof(cabecalho));
  memcpy(bruto + sizeof(cabecalho), rawData, bytesRaw);
  bool gravou = preferences.putBytes(FAILSAFE_REC_KEY, bruto, total) == total;
  free(bruto);
  if (!gravou) return false;
  carregarFailsafeCache();
  if (!failsafeCache.valido) return false;
  Serial.printf("Failsafe OFF salvo na NVS: %u pulsos, %u Hz, protocolo #%d.\n", (unsigned)length, (unsigned)carrierHz, protocolRecordId);
  return true;
}

void limparFailsafeRaw() {
  if (preferences.isKey(FAILSAFE_REC_KEY)) preferences.remove(FAILSAFE_REC_KEY);
  preferences.remove("fsRaw");
  preferences.remove("fsLen");
  preferences.remove("fsHz");
  preferences.remove("fsProto");
  failsafeCache = FailsafeCache();
  Serial.println("Failsafe OFF removido da NVS.");
}

void aplicarFailsafeDoServidor(JsonDocument& doc) {
  JsonArray rawArr = doc["raw"].as<JsonArray>();
  uint32_t carrierHz = doc["carrierHz"] | 38000;
  int protocolRecordId = doc["protocolRecordId"] | -1;
  if (rawArr.isNull() || rawArr.size() < 1 || rawArr.size() > MAX_RAW_IR_ENTRIES
      || carrierHz < FAILSAFE_CARRIER_MIN_HZ || carrierHz > FAILSAFE_CARRIER_MAX_HZ) {
    Serial.println("Failsafe rejeitado: RAW ou frequencia invalidos.");
    reportComando("failsafe_off", "rejeitado");
    enviarStatusFailsafe();
    return;
  }
  uint16_t count = (uint16_t)rawArr.size();
  uint16_t* rawData = new (std::nothrow) uint16_t[count];
  if (!rawData) {
    Serial.println("Failsafe rejeitado: sem memoria temporaria.");
    reportComando("failsafe_off", "falha");
    enviarStatusFailsafe();
    return;
  }
  uint16_t i = 0;
  for (JsonVariant v : rawArr) {
    if (i >= count) break;
    rawData[i++] = v.as<uint16_t>();
  }
  if (!duracaoRawAceitavel(rawData, i)) {
    delete[] rawData;
    Serial.println("Failsafe rejeitado: duracao total do RAW acima do limite.");
    reportComando("failsafe_off", "rejeitado");
    enviarStatusFailsafe();
    return;
  }
  if (failsafeIgualAoSalvo(rawData, i, carrierHz, protocolRecordId)) {
    delete[] rawData;
    enviarStatusFailsafe();
    return;
  }
  bool salvo = salvarFailsafeRaw(rawData, i, carrierHz, protocolRecordId);
  delete[] rawData;
  reportComando("failsafe_off", salvo ? "salvo" : "falha");
  enviarStatusFailsafe();
}

bool transmitirFailsafeSalvo() {
  if (!failsafeConfigurado()) {
    Serial.println("Failsafe ignorado: nenhum RAW OFF salvo na NVS.");
    reportComando("failsafe_off_local", "sem_raw");
    return false;
  }
  uint16_t length = failsafePulsosSalvos();
  uint16_t* rawData = new (std::nothrow) uint16_t[length];
  if (!rawData) {
    reportComando("failsafe_off_local", "sem_memoria");
    return false;
  }
  FailsafeRecordHeader cabecalho;
  if (!lerRegistroFailsafe(cabecalho, rawData, length) || cabecalho.length != length) {
    delete[] rawData;
    carregarFailsafeCache();
    reportComando("failsafe_off_local", "registro_invalido");
    return false;
  }
  bool retomarCaptura = isCapturing && runtimeMode == RUNTIME_CONFIG_CLONE;
  if (retomarCaptura) pausarReceptorIr();
  sendRawIR(rawData, length, failsafeCarrierHzSalvo() / 1000);
  if (retomarCaptura) retomarReceptorIr();
  delete[] rawData;
  lastKnownPower = false;
  powerConhecido = true;
  definirFailsafeLatch(true);
  ultimoComando = UltimoComandoIR();
  ultimoComando.valido = true;
  ultimoComando.tipo = "failsafe";
  ultimoComando.timestampMs = millis();
  reportComando("failsafe_off_local", "transmitido");
  Serial.println("Failsafe OFF transmitido localmente pelo switch, sem depender do servidor.");
  return true;
}

void preencherStatusFailsafe(JsonDocument& doc) {
  doc["failsafeConfigurado"] = failsafeConfigurado();
  doc["failsafePulsos"] = failsafePulsosSalvos();
  doc["failsafeCarrierHz"] = failsafeCarrierHzSalvo();
  doc["failsafeProtocolRecordId"] = failsafeProtocolRecordIdSalvo();
  doc["failsafeLatched"] = failsafeLatched;
}

void enviarStatusFailsafe() {
  if (!canalServidorAberto()) return;
  JsonDocument doc;
  doc["tipo"] = "failsafe_status";
  preencherStatusFailsafe(doc);
  preencherVersaoEstado(doc);
  String saida;
  serializeJson(doc, saida);
  enviarAoServidor(saida);
}

void configurarSwitchAcao() {
  pinMode(ACTION_SWITCH_PIN, INPUT_PULLUP);
  bool ativo = digitalRead(ACTION_SWITCH_PIN) == ACTION_SWITCH_ACTIVE_LEVEL;
  actionSwitchRawActive = ativo;
  actionSwitchStableActive = ativo;
  actionSwitchLongPressConsumed = ativo;
  actionSwitchLastChangeMs = millis();
  actionSwitchPressedSinceMs = ativo ? millis() : 0;
  esp_timer_create_args_t amostragem = {};
  amostragem.callback = &amostrarSwitchAcao;
  amostragem.name = "switch";
  if (esp_timer_create(&amostragem, &timerSwitchAcao) != ESP_OK) {
    timerSwitchAcao = nullptr;
  } else if (esp_timer_start_periodic(timerSwitchAcao, ACTION_SWITCH_AMOSTRA_US) != ESP_OK) {
    esp_timer_delete(timerSwitchAcao);
    timerSwitchAcao = nullptr;
  }
  if (!timerSwitchAcao) Serial.println("Switch: temporizador de amostragem indisponivel; leitura pelo laco principal.");
}

void amostrarSwitchAcao(void* arg) {
  const unsigned long agora = millis();
  const bool leituraAtiva = digitalRead(ACTION_SWITCH_PIN) == ACTION_SWITCH_ACTIVE_LEVEL;

  if (leituraAtiva != actionSwitchRawActive) {
    actionSwitchRawActive = leituraAtiva;
    actionSwitchLastChangeMs = agora;
    return;
  }
  if (agora - actionSwitchLastChangeMs < ACTION_SWITCH_DEBOUNCE_MS) return;

  if (leituraAtiva != actionSwitchStableActive) {
    actionSwitchStableActive = leituraAtiva;
    if (actionSwitchStableActive) {
      actionSwitchPressedSinceMs = agora;
      actionSwitchLongPressConsumed = false;
      return;
    }
    const bool foiPressaoLonga = actionSwitchLongPressConsumed;
    actionSwitchPressedSinceMs = 0;
    actionSwitchLongPressConsumed = false;
    if (!foiPressaoLonga) sinalizarSwitchAcao(false);
    return;
  }

  if (!actionSwitchStableActive || actionSwitchLongPressConsumed || actionSwitchPressedSinceMs == 0) return;
  if (agora - actionSwitchPressedSinceMs >= AP_SWITCH_HOLD_MS) {
    actionSwitchLongPressConsumed = true;
    sinalizarSwitchAcao(true);
  }
}

void sinalizarSwitchAcao(bool longo) {
  portENTER_CRITICAL(&muxSwitchAcao);
  if (longo) switchToqueLongoPendente = true;
  else switchToqueCurtoPendente = true;
  portEXIT_CRITICAL(&muxSwitchAcao);
}

void processarSwitchAcao() {
  if (!timerSwitchAcao) amostrarSwitchAcao(nullptr);
  portENTER_CRITICAL(&muxSwitchAcao);
  const bool longo = switchToqueLongoPendente;
  const bool curto = switchToqueCurtoPendente;
  switchToqueLongoPendente = false;
  switchToqueCurtoPendente = false;
  portEXIT_CRITICAL(&muxSwitchAcao);
  if (longo) abrirApTemporario();
  if (curto) transmitirFailsafeSalvo();
}

void sendRawIR(const uint16_t* rawData, uint16_t length, uint16_t frequency) {
  avisarAntesDoIr();
  irsend.sendRaw(rawData, length, frequency);
  atualizarBuzzer();
}

void sendKnownACState(decode_type_t protocol, float temp, bool power, bool turbo, const String& fan, bool swing) {
  if (!universalAC.isProtocolSupported(protocol)) return;
  if (temp < AC_TEMP_MIN) temp = AC_TEMP_MIN;
  if (temp > AC_TEMP_MAX) temp = AC_TEMP_MAX;
  universalAC.next.protocol = protocol;
  universalAC.next.power = power;
  universalAC.next.degrees = temp;
  universalAC.next.mode = stdAc::opmode_t::kCool;
  universalAC.next.turbo = turbo;

  if (fan == "low") universalAC.next.fanspeed = stdAc::fanspeed_t::kLow;
  else if (fan == "medio") universalAC.next.fanspeed = stdAc::fanspeed_t::kMedium;
  else if (fan == "alto") universalAC.next.fanspeed = stdAc::fanspeed_t::kHigh;
  else if (fan == "max" || turbo) universalAC.next.fanspeed = stdAc::fanspeed_t::kMax;
  else universalAC.next.fanspeed = stdAc::fanspeed_t::kAuto;

  universalAC.next.swingv = swing ? stdAc::swingv_t::kAuto : stdAc::swingv_t::kOff;

  avisarAntesDoIr();
  universalAC.sendAc();
  atualizarBuzzer();
}

void atualizarLeituraSensores() {
  if (aht10Presente) {
    aht10Releituras = 0;
    aht10EsperaAtualMs = AHT10_ESPERA_MEDICAO_MS;
    aht10MedicaoPendente = escreverComandoAht10(AHT10_COMANDO_MEDIR);
    aht10MedicaoDisparadaEm = millis();
    if (!aht10MedicaoPendente) {
      ultimaLeituraTemp = NAN;
      ultimaLeituraHum = NAN;
      registrarFalhaAht10();
    }
    return;
  }
  ultimaLeituraTemp = dht.readTemperature();
  ultimaLeituraHum = dht.readHumidity();
  if (isnan(ultimaLeituraTemp) && millis() - aht10UltimaSondagem >= AHT10_SONDAGEM_INTERVALO_MS) sondarAht10();
}

void iniciarDht() {
  if (dhtIniciado) return;
  dht.begin();
  dhtIniciado = true;
}

void sondarAht10() {
  aht10UltimaSondagem = millis();
  if (!iniciarAht10()) return;
  aht10Presente = true;
  aht10Falhas = 0;
  Serial.println("Sensor AHT10 encontrado no I2C (0x38).");
}

void registrarFalhaAht10() {
  if (++aht10Falhas < AHT10_MAX_FALHAS) return;
  aht10Presente = false;
  aht10MedicaoPendente = false;
  aht10Falhas = 0;
  aht10UltimaSondagem = millis();
  Wire.end();
  iniciarDht();
  Serial.println("Sensor AHT10 sem resposta; usando o DHT11 ate a proxima sondagem.");
}

bool iniciarAht10() {
  Wire.setTimeOut(AHT10_I2C_TIMEOUT_MS);
  if (!Wire.begin(AHT10_SDA_PIN, AHT10_SCL_PIN)) return false;
  Wire.beginTransmission(AHT10_ENDERECO);
  if (Wire.endTransmission() == 0
      && (escreverComandoAht10(AHT10_COMANDO_INICIAR) || escreverComandoAht10(AHT10_COMANDO_INICIAR_AHT20))) return true;
  Wire.end();
  return false;
}

bool escreverComandoAht10(const uint8_t comando[3]) {
  Wire.beginTransmission(AHT10_ENDERECO);
  Wire.write(comando, 3);
  return Wire.endTransmission() == 0;
}

void concluirMedicaoAht10() {
  aht10MedicaoPendente = false;
  uint8_t dados[6] = {0, 0, 0, 0, 0, 0};
  float temperatura = NAN;
  float umidade = NAN;
  const bool recebeu = Wire.requestFrom(AHT10_ENDERECO, (uint8_t)6) == 6;
  if (recebeu) {
    for (uint8_t i = 0; i < 6; i++) dados[i] = Wire.read();
  } else {
    while (Wire.available()) Wire.read();
  }
  switch (aht10Classificar(recebeu, dados, aht10Releituras)) {
    case AHT10_OCUPADO:
      aht10Releituras++;
      aht10EsperaAtualMs = AHT10_RELEITURA_MS;
      aht10MedicaoDisparadaEm = millis();
      aht10MedicaoPendente = true;
      return;
    case AHT10_LIDO:
      aht10Converter(dados, &temperatura, &umidade);
      aht10Falhas = 0;
      break;
    case AHT10_FALHOU:
      registrarFalhaAht10();
      break;
  }
  ultimaLeituraTemp = temperatura;
  ultimaLeituraHum = umidade;
}

const char* sensorAtualTexto() {
  if (isnan(ultimaLeituraTemp)) return "nenhum";
  return aht10Presente ? "aht10" : "dht11";
}

String urlServidor(const char* path) {
  String esquema = tlsModo == "off" ? "http://" : "https://";
  return esquema + serverHost + ":" + String(serverPort) + path;
}

bool iniciarClienteHttp(HTTPClient& http, WiFiClientSecure& clienteSeguro, const String& url) {
  if (tlsModo == "off") {
    return http.begin(url);
  }
  if (tlsModo == "ca") {
    clienteSeguro.setCACert(ISRG_ROOT_X1);
  } else {
    clienteSeguro.setInsecure();
  }
  clienteSeguro.setHandshakeTimeout(HTTP_TLS_HANDSHAKE_TIMEOUT_S);
  return http.begin(clienteSeguro, url);
}

int executarHttpPost(const String& url, const String& payload, String& resposta) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("HTTP post falhou: WiFi nao conectado.");
    return -1;
  }

  HTTPClient http;
  WiFiClientSecure clienteSeguro;
  if (!iniciarClienteHttp(http, clienteSeguro, url)) {
    Serial.println("HTTP post falhou: nao foi possivel iniciar a conexao.");
    return -1;
  }
  http.setTimeout(HTTP_CLIENT_TIMEOUT_MS);
  http.setConnectTimeout(HTTP_CLIENT_TIMEOUT_MS);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("x-device-mac", WiFi.macAddress());
  if (deviceId.length() > 0 && deviceSecret.length() > 0) {
    http.addHeader("x-device-id", deviceId);
    http.addHeader("x-device-secret", deviceSecret);
  }
  int statusCode = http.POST(payload);
  resposta = http.getString();
  http.end();

  Serial.printf("HTTP POST %s -> %d\n", url.c_str(), statusCode);
  if (statusCode < 200 || statusCode >= 300) Serial.printf("Falha no POST: %d, resposta: %s\n", statusCode, resposta.c_str());
  return statusCode;
}

bool sendHttpPost(const String& url, const String& payload) {
  String resposta;
  int statusCode = executarHttpPost(url, payload, resposta);
  return statusCode >= 200 && statusCode < 300;
}

void identificarSalaNoServidor() {
  JsonDocument doc;
  doc["mac"] = WiFi.macAddress();
  doc["ip"] = WiFi.localIP().toString();
  doc["fw"] = FW_VERSAO;

  String payload;
  serializeJson(doc, payload);
  String resposta;
  int statusCode = executarHttpPost(urlServidor(SERVER_IDENTIFICACAO_PATH), payload, resposta);
  if (statusCode != 200 && statusCode != 202) return;

  JsonDocument retorno;
  if (deserializeJson(retorno, resposta)) return;
  if (statusCode == 202 || retorno["pendente"] == true) {
    if (salaId.length() > 0) {
      salaId = "";
      powerConhecido = false;
      wsCliente.setReconnectInterval(0);
      wsCliente.disconnect();
      wsConfigurado = false;
      salaWsConfigurada = "";
      estadoWsServidor = WS_ESTADO_DESCONECTADO;
      Serial.println("Vinculo por MAC removido. Aguardando nova sala.");
    }
    return;
  }

  String novaSala = retorno["sala"] | "";
  if (novaSala.length() == 0) return;
  if (novaSala != salaId) {
    if (wsConfigurado) wsCliente.disconnect();
    salaId = novaSala;
    powerConhecido = false;
    wsConfigurado = false;
    salaWsConfigurada = "";
    Serial.println("Sala identificada pelo servidor: " + salaId);
  }
  conectarWsServidor();
}

void sendHeartbeat() {
  if (!configuracaoValida() || salaId.length() == 0) return;

  JsonDocument doc;
  doc["sala"] = salaId;
  if (powerConhecido) doc["ligado"] = lastKnownPower;
  if (!isnan(ultimaLeituraTemp)) doc["temperatura"] = ultimaLeituraTemp;
  if (!isnan(ultimaLeituraHum)) doc["umidade"] = ultimaLeituraHum;
  doc["sensor"] = sensorAtualTexto();
  doc["mac"] = WiFi.macAddress();
  doc["ip"] = WiFi.localIP().toString();
  doc["fw"] = FW_VERSAO;

  String payload;
  serializeJson(doc, payload);

  String url = urlServidor(SERVER_HEARTBEAT_PATH);
  sendHttpPost(url, payload);
}

void reportComando(const String& cmd, const String& valor) {
  if (!canalServidorAberto()) return;

  JsonDocument doc;
  doc["tipo"] = "comando";
  doc["cmd"] = cmd;
  if (valor.length() > 0) doc["valor"] = valor;

  String payload;
  serializeJson(doc, payload);

  enviarAoServidor(payload);
}

void verificarValidacaoOta() {
  const unsigned long agora = millis();
  if ((long)(agora - otaValidacaoLimite) >= 0) {
    Serial.println("Autovalidacao falhou dentro do prazo: revertendo para o firmware anterior.");
    esp_err_t r = esp_ota_mark_app_invalid_rollback_and_reboot();
    Serial.printf("Rollback indisponivel (%d): seguindo com a imagem atual, ja verificada por hash.\n", r);
    esp_ota_mark_app_valid_cancel_rollback();
    otaAutovalidacaoFalhou = true;
    otaPendenteValidacao = false;
    return;
  }

  bool nucleoOk = littleFsOk && canalServidorAberto() && (meshNoAtivo() || WiFi.status() == WL_CONNECTED);
  static unsigned long ultimaConfirmacaoTentada = 0;
  static bool confirmacaoTentada = false;
  if (nucleoOk && (!confirmacaoTentada || agora - ultimaConfirmacaoTentada >= OTA_CONFIRMACAO_INTERVALO_MS)) {
    confirmacaoTentada = true;
    ultimaConfirmacaoTentada = agora;
    esp_err_t confirmacao = esp_ota_mark_app_valid_cancel_rollback();
    if (confirmacao == ESP_OK) {
      Serial.println("Autovalidacao OK: novo firmware confirmado.");
      otaPendenteValidacao = false;
      reportarOtaValidado();
      return;
    }
    static bool falhaDeConfirmacaoRelatada = false;
    if (!falhaDeConfirmacaoRelatada) {
      Serial.printf("Autovalidacao: falha ao confirmar o firmware (%d).\n", confirmacao);
      falhaDeConfirmacaoRelatada = true;
    }
  }
}

void bytesParaHex(const uint8_t* dados, size_t n, char* saida) {
  static const char* hex = "0123456789abcdef";
  for (size_t i = 0; i < n; i++) {
    saida[i * 2] = hex[(dados[i] >> 4) & 0x0F];
    saida[i * 2 + 1] = hex[dados[i] & 0x0F];
  }
  saida[n * 2] = '\0';
}

void reportarOtaResultado(bool ok, const String& erro) {
  if (!canalServidorAberto()) return;
  JsonDocument doc;
  doc["tipo"] = "ota_resultado";
  doc["resultado"] = ok ? "ok" : "erro";
  if (!ok) doc["erro"] = erro;
  doc["versao"] = FW_VERSAO;
  String payload;
  serializeJson(doc, payload);
  enviarAoServidor(payload);
}

void reportarOtaProgresso(size_t recebido, size_t total) {
  if (!canalServidorAberto()) return;
  JsonDocument doc;
  doc["tipo"] = "ota_progresso";
  doc["recebido"] = recebido;
  doc["total"] = total;
  String payload;
  serializeJson(doc, payload);
  enviarAoServidor(payload);
}

void iniciarOtaOferta(JsonDocument& doc) {
  if (otaEmAndamento) {
    reportarOtaResultado(false, "atualizacao ja em andamento");
    return;
  }
  if (runtimeMode != RUNTIME_OPERATION) {
    reportarOtaResultado(false, "dispositivo em modo de configuracao");
    return;
  }
  if (meshNoAtivo()) {
    reportarOtaResultado(false, "atualizacao OTA indisponivel para placas conectadas pela malha");
    return;
  }
  if (WiFi.status() != WL_CONNECTED) {
    reportarOtaResultado(false, "sem Wi-Fi");
    return;
  }

  String versao = doc["versao"] | "";
  String shaEsperado = doc["sha256"] | "";
  size_t tamanho = doc["tamanho"] | 0;
  String caminho = doc["caminho"] | "/dispositivo/firmware";
  String tentativa = doc["tentativa"] | "";
  shaEsperado.toLowerCase();
  if (tentativa.length() > 64) tentativa = "";

  if (tamanho < 65536 || shaEsperado.length() != 64) {
    reportarOtaResultado(false, "oferta de firmware invalida");
    return;
  }
  if (versaoSemanticaMenor(versao, FW_VERSAO)) {
    reportarOtaResultado(false, "downgrade de firmware bloqueado");
    return;
  }

  const esp_partition_t* destino = esp_ota_get_next_update_partition(NULL);
  if (!destino) {
    reportarOtaResultado(false, "sem particao OTA (regrave por USB para habilitar)");
    return;
  }
  if (tamanho > destino->size) {
    reportarOtaResultado(false, "firmware maior que a particao OTA");
    return;
  }

  otaEmAndamento = true;
  ofertaOta.pendente = true;
  ofertaOta.versao = versao;
  ofertaOta.sha256 = shaEsperado;
  ofertaOta.tamanho = tamanho;
  ofertaOta.caminho = caminho;
  ofertaOta.tentativa = tentativa;
}

void executarOtaPendente() {
  ofertaOta.pendente = false;
  const String versao = ofertaOta.versao;
  const String shaEsperado = ofertaOta.sha256;
  const size_t tamanho = ofertaOta.tamanho;
  const String caminho = ofertaOta.caminho;
  const String tentativa = ofertaOta.tentativa;
  Serial.printf("OTA: iniciando atualizacao para %s (%u bytes).\n", versao.c_str(), (unsigned)tamanho);

  String url = urlServidor((caminho + "?sala=" + salaId).c_str());
  HTTPClient http;
  WiFiClientSecure clienteSeguro;
  bool iniciou = iniciarClienteHttp(http, clienteSeguro, url);
  if (!iniciou) {
    otaEmAndamento = false;
    reportarOtaResultado(false, "falha ao abrir conexao com o servidor");
    return;
  }
  http.setTimeout(OTA_HTTP_TIMEOUT_MS);
  http.setConnectTimeout(OTA_HTTP_TIMEOUT_MS);
  http.addHeader("x-device-mac", WiFi.macAddress());
  if (deviceId.length() > 0 && deviceSecret.length() > 0) {
    http.addHeader("x-device-id", deviceId);
    http.addHeader("x-device-secret", deviceSecret);
  }

  int codigo = http.GET();
  if (codigo != 200) {
    http.end();
    otaEmAndamento = false;
    reportarOtaResultado(false, "download retornou HTTP " + String(codigo));
    return;
  }

  int contentLength = http.getSize();
  if (contentLength > 0 && (size_t)contentLength != tamanho) {
    http.end();
    otaEmAndamento = false;
    reportarOtaResultado(false, "tamanho do download difere da oferta");
    return;
  }

  if (!Update.begin(tamanho)) {
    http.end();
    otaEmAndamento = false;
    reportarOtaResultado(false, "Update.begin falhou: " + String(Update.errorString()));
    return;
  }

  mbedtls_md_context_t sha;
  mbedtls_md_init(&sha);
  if (mbedtls_md_setup(&sha, mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), 0) != 0 || mbedtls_md_starts(&sha) != 0) {
    Update.abort();
    http.end();
    mbedtls_md_free(&sha);
    otaEmAndamento = false;
    reportarOtaResultado(false, "sem memoria para o hash da OTA");
    return;
  }

  WiFiClient* stream = http.getStreamPtr();
  uint8_t* buffer = (uint8_t*)malloc(OTA_BUFFER_BYTES);
  if (!buffer) {
    Update.abort();
    http.end();
    mbedtls_md_free(&sha);
    otaEmAndamento = false;
    reportarOtaResultado(false, "sem memoria para o buffer de OTA");
    return;
  }

  size_t recebido = 0;
  size_t ultimoProgresso = 0;
  unsigned long ultimaAtividade = millis();
  const unsigned long inicioDownload = millis();
  bool falhou = false;
  String erro;

  while (recebido < tamanho) {
    processarSwitchAcao();
    atualizarBuzzer();
    atualizarLedRede();
    if ((long)(millis() - inicioDownload) > (long)OTA_TOTAL_TIMEOUT_MS) {
      falhou = true;
      erro = "download excedeu o tempo maximo total";
      break;
    }
    int disponivel = stream->available();
    if (disponivel > 0) {
      size_t aLer = (size_t)disponivel < OTA_BUFFER_BYTES ? (size_t)disponivel : OTA_BUFFER_BYTES;
      if (aLer > tamanho - recebido) aLer = tamanho - recebido;
      int lidos = stream->readBytes(buffer, aLer);
      if (lidos > 0) {
        if (Update.write(buffer, lidos) != (size_t)lidos) {
          falhou = true;
          erro = "falha ao gravar o flash: " + String(Update.errorString());
          break;
        }
        mbedtls_md_update(&sha, buffer, lidos);
        recebido += lidos;
        ultimaAtividade = millis();
        if (recebido - ultimoProgresso >= OTA_PROGRESSO_INTERVALO_BYTES) {
          ultimoProgresso = recebido;
          reportarOtaProgresso(recebido, tamanho);
        }
      }
    } else {
      if (!http.connected() && recebido < tamanho) {
        falhou = true;
        erro = "conexao encerrada antes do fim do firmware";
        break;
      }
      if ((long)(millis() - ultimaAtividade) > (long)OTA_HTTP_TIMEOUT_MS) {
        falhou = true;
        erro = "tempo esgotado durante o download";
        break;
      }
      delay(1);
    }
    wsCliente.loop();
    yield();
  }

  free(buffer);
  http.end();

  if (!falhou) {
    uint8_t shaCalc[32];
    mbedtls_md_finish(&sha, shaCalc);
    char shaHex[65];
    bytesParaHex(shaCalc, 32, shaHex);
    if (shaEsperado != shaHex) {
      falhou = true;
      erro = "sha256 divergente";
    }
  }
  mbedtls_md_free(&sha);

  if (falhou) {
    Update.abort();
    otaEmAndamento = false;
    Serial.printf("OTA: falhou (%s). Firmware atual mantido.\n", erro.c_str());
    reportarOtaResultado(false, erro);
    return;
  }

  if (!Update.end(true)) {
    otaEmAndamento = false;
    reportarOtaResultado(false, "Update.end falhou: " + String(Update.errorString()));
    return;
  }

  if (tentativa.length() > 0) {
    preferences.putString(OTA_TENTATIVA_KEY, tentativa);
    preferences.putString(OTA_SHA_KEY, shaEsperado);
  } else {
    if (preferences.isKey(OTA_TENTATIVA_KEY)) preferences.remove(OTA_TENTATIVA_KEY);
    if (preferences.isKey(OTA_SHA_KEY)) preferences.remove(OTA_SHA_KEY);
  }
  Serial.println("OTA: firmware gravado e verificado. Reiniciando para validacao.");
  reportarOtaResultado(true, "");
  reportComando("ota", "gravado versao=" + versao);
  agendarReinicio(1200);
}

bool versaoSemanticaMenor(const String& candidata, const String& atual) {
  unsigned int c1, c2, c3, a1, a2, a3;
  char extraC, extraA;
  if (sscanf(candidata.c_str(), "%u.%u.%u%c", &c1, &c2, &c3, &extraC) != 3) return false;
  if (sscanf(atual.c_str(), "%u.%u.%u%c", &a1, &a2, &a3, &extraA) != 3) return false;
  if (c1 != a1) return c1 < a1;
  if (c2 != a2) return c2 < a2;
  return c3 < a3;
}
