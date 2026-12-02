import { Kafka, logLevel, type SASLOptions } from "kafkajs";
import { decryptSecret } from "./monitoring";

export interface AlertDestinationRow {
  id: number;
  name: string;
  type: "discord" | "email" | "webhook" | "slack" | "kafka" | string;
  config_encrypted: string;
  enabled: boolean | number;
}

export interface KafkaAlertConfig {
  brokers: string[] | string;
  topic: string;
  client_id?: string;
  ssl?: boolean;
  sasl_mechanism?: "" | "plain" | "scram-sha-256" | "scram-sha-512";
  sasl_username?: string;
  sasl_password?: string;
}

export interface ServiceAlertPayload {
  serviceName: string;
  serviceId: number;
  previousStatus?: string;
  currentStatus: "healthy" | "degraded" | "down";
  detail: string;
  failedAssets?: { name: string; message: string; responseCode: number | null }[];
  totalAssets?: number;
  timestamp?: string;
}

export interface AssetCheckKafkaPayload {
  serviceName: string;
  serviceId: number | null;
  assetName: string;
  assetId: string;
  url: string;
  status: "healthy" | "degraded" | "down" | "unknown";
  isUp: boolean;
  statusCode: number | null;
  responseTimeMs: number | null;
  message: string | null;
  error: string | null;
  timestamp?: string;
}

export async function sendDiscordNotification(webhookUrl: string, payload: ServiceAlertPayload): Promise<void> {
  const isHealthy = payload.currentStatus === "healthy";
  const isDown = payload.currentStatus === "down";
  const title = isHealthy
    ? `✅ [Recovered] ${payload.serviceName} is HEALTHY`
    : isDown
    ? `🔴 [Outage Alert] ${payload.serviceName} is DOWN`
    : `⚠️ [Degraded Alert] ${payload.serviceName} is DEGRADED`;

  const color = isHealthy ? 0x22c55e : isDown ? 0xef4444 : 0xf59e0b;

  const fields: { name: string; value: string; inline?: boolean }[] = [
    { name: "Service", value: payload.serviceName, inline: true },
    { name: "Current Status", value: payload.currentStatus.toUpperCase(), inline: true },
  ];

  if (payload.failedAssets && payload.failedAssets.length > 0) {
    const list = payload.failedAssets
      .slice(0, 5)
      .map((a) => `• **${a.name}**: ${a.message}${a.responseCode ? ` (HTTP ${a.responseCode})` : ""}`)
      .join("\n");
    fields.push({ name: "Affected Assets", value: list, inline: false });
  }

  const embed = {
    title,
    description: payload.detail,
    color,
    fields,
    timestamp: payload.timestamp || new Date().toISOString(),
    footer: { text: "Pixxel247 Service Status Monitor" },
  };

  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ embeds: [embed] }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Discord webhook returned HTTP ${res.status}: ${text}`);
  }
}

export async function sendSlackNotification(webhookUrl: string, payload: ServiceAlertPayload): Promise<void> {
  const isHealthy = payload.currentStatus === "healthy";
  const icon = isHealthy ? "✅" : payload.currentStatus === "down" ? "🔴" : "⚠️";
  const text = `${icon} *${payload.serviceName}* is now *${payload.currentStatus.toUpperCase()}*\n${payload.detail}`;

  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Slack webhook returned HTTP ${res.status}: ${errText}`);
  }
}

export async function sendGenericWebhookNotification(
  url: string,
  payload: ServiceAlertPayload,
  customHeaders?: Record<string, string>
): Promise<void> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "Pixxel247-ServiceStatus/1.0",
      ...(customHeaders || {}),
    },
    body: JSON.stringify({
      event: "service_status_change",
      ...payload,
      timestamp: payload.timestamp || new Date().toISOString(),
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Webhook endpoint returned HTTP ${res.status}: ${errText}`);
  }
}

export async function sendEmailNotification(
  config: { to: string; webhook_relay_url?: string; from?: string },
  payload: ServiceAlertPayload
): Promise<void> {
  if (config.webhook_relay_url) {
    await sendGenericWebhookNotification(config.webhook_relay_url, payload, { "X-Recipient-Email": config.to });
    return;
  }
  console.log(`[Email Alert] To: ${config.to} | Service: ${payload.serviceName} | Status: ${payload.currentStatus} | Detail: ${payload.detail}`);
}

function createKafkaClient(config: KafkaAlertConfig): { kafka: Kafka; topic: string } {
  const brokers = Array.isArray(config.brokers)
    ? config.brokers.map((b) => String(b).trim()).filter(Boolean)
    : String(config.brokers || "")
        .split(",")
        .map((b) => b.trim())
        .filter(Boolean);

  const topic = String(config.topic || "").trim();
  if (brokers.length === 0) throw new Error("Kafka broker list is required");
  if (!topic) throw new Error("Kafka topic is required");

  let sasl: SASLOptions | undefined;
  if (config.sasl_mechanism && ["plain", "scram-sha-256", "scram-sha-512"].includes(config.sasl_mechanism)) {
    sasl = {
      mechanism: config.sasl_mechanism as "plain" | "scram-sha-256" | "scram-sha-512",
      username: String(config.sasl_username || ""),
      password: String(config.sasl_password || ""),
    };
  }

  const kafka = new Kafka({
    clientId: String(config.client_id || "pixxel247").trim() || "pixxel247",
    brokers,
    ssl: Boolean(config.ssl),
    sasl,
    connectionTimeout: 5000,
    requestTimeout: 10000,
    retry: { retries: 2 },
    logLevel: logLevel.ERROR,
  });

  return { kafka, topic };
}

export async function sendKafkaNotification(
  config: KafkaAlertConfig,
  payload: ServiceAlertPayload
): Promise<void> {
  const { kafka, topic } = createKafkaClient(config);

  const time = payload.timestamp || new Date().toISOString();
  const errorSummary =
    payload.currentStatus === "healthy"
      ? null
      : payload.failedAssets && payload.failedAssets.length > 0
      ? payload.failedAssets
          .map((a) => `${a.name}: ${a.message}${a.responseCode ? ` (HTTP ${a.responseCode})` : ""}`)
          .join("; ")
      : payload.detail || `Service is ${payload.currentStatus}`;

  const messagePayload = {
    event: "service_status_change",
    source: "pixxel247",
    service: payload.serviceName,
    serviceId: payload.serviceId,
    status: payload.currentStatus,
    previousStatus: payload.previousStatus ?? null,
    time,
    error: errorSummary,
    detail: payload.detail,
    failedAssets: payload.failedAssets ?? [],
    totalAssets: payload.totalAssets ?? null,
  };

  const producer = kafka.producer();
  try {
    await producer.connect();
    await producer.send({
      topic,
      messages: [
        {
          key: String(payload.serviceId || payload.serviceName),
          value: JSON.stringify(messagePayload),
          headers: {
            source: "pixxel247",
            event: "service_status_change",
            service: payload.serviceName,
            status: payload.currentStatus,
          },
        },
      ],
    });
  } finally {
    await producer.disconnect().catch(() => {});
  }
}

export async function sendKafkaCheckEvent(
  destination: AlertDestinationRow,
  payload: AssetCheckKafkaPayload
): Promise<void> {
  if (!destination.enabled || destination.type !== "kafka") return;
  const configJson = decryptSecret(destination.config_encrypted);
  if (!configJson) throw new Error("Kafka destination config could not be decrypted");

  const config = JSON.parse(configJson) as KafkaAlertConfig;
  const { kafka, topic } = createKafkaClient(config);

  const time = payload.timestamp || new Date().toISOString();
  const messagePayload = {
    event: "asset_check",
    source: "pixxel247",
    service: payload.serviceName,
    serviceId: payload.serviceId,
    asset: payload.assetName,
    assetId: payload.assetId,
    url: payload.url,
    status: payload.status,
    isUp: payload.isUp,
    statusCode: payload.statusCode,
    responseTimeMs: payload.responseTimeMs,
    time,
    error: payload.error,
    message: payload.message,
  };

  const producer = kafka.producer();
  try {
    await producer.connect();
    await producer.send({
      topic,
      messages: [
        {
          key: String(payload.serviceId ?? payload.assetId),
          value: JSON.stringify(messagePayload),
          headers: {
            source: "pixxel247",
            event: "asset_check",
            service: payload.serviceName,
            status: payload.status,
          },
        },
      ],
    });
  } finally {
    await producer.disconnect().catch(() => {});
  }
}

export async function dispatchAlertToDestination(
  destination: AlertDestinationRow,
  payload: ServiceAlertPayload
): Promise<void> {
  if (!destination.enabled) return;
  const configJson = decryptSecret(destination.config_encrypted);
  if (!configJson) throw new Error("Destination config could not be decrypted");

  const config = JSON.parse(configJson);

  switch (destination.type) {
    case "discord":
      if (!config.webhook_url) throw new Error("Discord webhook URL is missing");
      await sendDiscordNotification(config.webhook_url, payload);
      break;

    case "slack":
      if (!config.webhook_url) throw new Error("Slack webhook URL is missing");
      await sendSlackNotification(config.webhook_url, payload);
      break;

    case "webhook":
      if (!config.url) throw new Error("Webhook target URL is missing");
      await sendGenericWebhookNotification(config.url, payload, config.headers);
      break;

    case "email":
      if (!config.to) throw new Error("Email recipient address is missing");
      await sendEmailNotification(config, payload);
      break;

    case "kafka":
      await sendKafkaNotification(config, payload);
      break;

    default:
      console.warn(`[alerts] Unknown destination type: ${destination.type}`);
  }
}
