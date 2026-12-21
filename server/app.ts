import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import express, { Request, Response } from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import twilio from 'twilio';
import {
  AppConfig,
  hasLiveGeminiKey,
  hasLiveTwilioCredentials,
  loadConfig,
  resolveWsRelayUrl,
} from './config.js';
import { RelayDeskStore } from './store.js';
import { buildConnectActionTwiml, buildConversationRelayTwiml } from './twiml.js';
import { ConversationRelayHub } from './conversationRelay.js';

export interface RelayDeskServerInstance {
  app: express.Express;
  server: http.Server;
  store: RelayDeskStore;
  hub: ConversationRelayHub;
  config: AppConfig;
  start: (portOverride?: number) => Promise<number>;
  stop: () => Promise<void>;
}

const E164_REGEX = /^\+[1-9]\d{7,14}$/;

export function createRelayDeskServer(
  configOverrides: Partial<AppConfig> = {}
): RelayDeskServerInstance {
  const config = loadConfig(configOverrides);
  const store = new RelayDeskStore(config.storeFilePath);
  const hub = new ConversationRelayHub(config, store);

  const app = express();
  app.set('trust proxy', true);
  app.use(cors());
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());

  // Sliding-window IP rate limiter for POST /api/call-judge
  const callTimestampsByIp = new Map<string, number[]>();

  const validateWebhookIfConfigured = (req: Request, res: Response): boolean => {
    if (!config.twilioValidateSignature) return true;
    const signature = req.header('x-twilio-signature') || '';
    if (!signature || !config.twilioAuthToken) {
      res.status(403).type('text/plain').send('Invalid X-Twilio-Signature');
      return false;
    }
    const url = `${config.publicBaseUrl}${req.originalUrl}`;
    const valid = twilio.validateRequest(
      config.twilioAuthToken,
      signature,
      url,
      (req.body || {}) as Record<string, string>
    );
    if (!valid) {
      res.status(403).type('text/plain').send('Invalid X-Twilio-Signature');
      return false;
    }
    return true;
  };

  const inferRequestBaseUrl = (req: Request): string => {
    if (
      process.env.PUBLIC_BASE_URL ||
      (config.publicBaseUrl && !config.publicBaseUrl.includes('localhost'))
    ) {
      return config.publicBaseUrl;
    }
    const proto = (req.header('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
    const host = req.header('x-forwarded-host') || req.header('host');
    if (host) {
      return `${proto}://${host}`;
    }
    return config.publicBaseUrl;
  };

  // ---------------------------------------------------------------------------
  // Twilio Voice & ConversationRelay TwiML Webhooks
  // ---------------------------------------------------------------------------
  const handleInboundTwiml = (req: Request, res: Response) => {
    if (!validateWebhookIfConfigured(req, res)) return;
    const callerPhone =
      (req.body?.From as string | undefined) ||
      (req.query?.From as string | undefined) ||
      '';
    const xml = buildConversationRelayTwiml(config, {
      direction: 'inbound',
      callerPhone,
      baseUrlOverride: inferRequestBaseUrl(req),
    });
    res.status(200).type('text/xml').send(xml);
  };

  const handleOutboundTwiml = (req: Request, res: Response) => {
    if (!validateWebhookIfConfigured(req, res)) return;
    const targetPhone =
      (req.query?.to as string | undefined) ||
      (req.body?.To as string | undefined) ||
      '';
    const xml = buildConversationRelayTwiml(config, {
      direction: 'outbound',
      callerPhone: targetPhone,
      baseUrlOverride: inferRequestBaseUrl(req),
    });
    res.status(200).type('text/xml').send(xml);
  };

  app.post('/twiml/inbound', handleInboundTwiml);
  app.get('/twiml/inbound', handleInboundTwiml);

  app.post('/twiml/outbound', handleOutboundTwiml);
  app.get('/twiml/outbound', handleOutboundTwiml);

  app.post('/twiml/connect-action', (req: Request, res: Response) => {
    if (!validateWebhookIfConfigured(req, res)) return;
    const xml = buildConnectActionTwiml(config, req.body || {});
    res.status(200).type('text/xml').send(xml);
  });

  // ---------------------------------------------------------------------------
  // REST API for Live Operator Dispatch Console & Hosted Judge Call Trigger
  // ---------------------------------------------------------------------------
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      service: 'RelayDesk AI — Twilio ConversationRelay Dispatcher',
      wsEndpoint: resolveWsRelayUrl(config.publicBaseUrl),
      liveTwilioConfigured: hasLiveTwilioCredentials(config),
      liveGeminiConfigured: hasLiveGeminiKey(config),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/state', (req: Request, res: Response) => {
    const base = inferRequestBaseUrl(req);
    res.json({
      store: store.getSnapshot(),
      activeCalls: hub.getActiveCalls(),
      system: {
        twilioPhoneNumber: config.twilioPhoneNumber,
        onCallEscalationNumber: config.onCallEscalationNumber,
        wsRelayUrl: resolveWsRelayUrl(base),
        ttsProvider: config.twilioTtsProvider,
        ttsVoice: config.twilioTtsVoice,
        sttProvider: config.twilioSttProvider,
        sttModel: config.twilioSttModel,
        liveTwilioConfigured: hasLiveTwilioCredentials(config),
        liveGeminiConfigured: hasLiveGeminiKey(config),
        llmEngine: hasLiveGeminiKey(config)
          ? `Google Gemini (${config.geminiModel})`
          : 'Deterministic Clinical NLU + Gemini Ready',
        passcodeRequired: Boolean(config.judgeCallPasscode),
        sampleTwiml: buildConversationRelayTwiml(config, {
          direction: 'inbound',
          callerPhone: '+14155550142',
          baseUrlOverride: base,
        }),
      },
    });
  });

  app.post('/api/call-judge', async (req: Request, res: Response) => {
    const rawPhone = String(req.body?.phoneNumber || req.body?.to || '').trim();
    const cleanedPhone = rawPhone.replace(/[\s()-]/g, '');
    const normalizedE164 =
      cleanedPhone.startsWith('+')
        ? cleanedPhone
        : /^\d{10}$/.test(cleanedPhone)
          ? `+1${cleanedPhone}`
          : cleanedPhone;

    if (!E164_REGEX.test(normalizedE164)) {
      res.status(400).json({
        ok: false,
        error: 'Please enter a valid E.164 phone number (for example, +14155550142).',
      });
      return;
    }

    if (config.judgeCallPasscode) {
      const providedPasscode = String(req.body?.passcode || '').trim();
      if (providedPasscode !== config.judgeCallPasscode) {
        res.status(403).json({
          ok: false,
          error: 'Invalid judge trigger passcode.',
        });
        return;
      }
    }

    const clientIp = req.ip || 'local';
    const now = Date.now();
    const oneHourAgo = now - 60 * 60 * 1000;
    const recentHits = (callTimestampsByIp.get(clientIp) || []).filter(
      (ts) => ts > oneHourAgo
    );

    if (recentHits.length >= config.judgeCallRateLimitPerHour) {
      res.status(429).json({
        ok: false,
        error: `Rate limit exceeded (${config.judgeCallRateLimitPerHour} outbound test calls per hour). Use the In-Browser Voice Call Simulator or dial ${config.twilioPhoneNumber} directly.`,
      });
      return;
    }

    recentHits.push(now);
    callTimestampsByIp.set(clientIp, recentHits);

    const effectiveBase = inferRequestBaseUrl(req);
    const outboundTwimlUrl = `${effectiveBase}/twiml/outbound?to=${encodeURIComponent(normalizedE164)}`;

    if (hasLiveTwilioCredentials(config)) {
      try {
        const client = twilio(config.twilioAccountSid, config.twilioAuthToken);
        const call = await client.calls.create({
          to: normalizedE164,
          from: config.twilioPhoneNumber,
          url: outboundTwimlUrl,
        });

        res.status(200).json({
          ok: true,
          mode: 'live-pstn',
          callSid: call.sid,
          to: normalizedE164,
          from: config.twilioPhoneNumber,
          twimlUrl: outboundTwimlUrl,
          message: `Dialing ${normalizedE164} now via Twilio Programmable Voice + ConversationRelay.`,
        });
        return;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Twilio REST error';
        res.status(502).json({
          ok: false,
          error: `Twilio Calls.create error: ${errMsg}`,
        });
        return;
      }
    }

    const sandboxCallSid = `CA${crypto.randomBytes(16).toString('hex')}`;
    res.status(200).json({
      ok: true,
      mode: 'sandbox-preview',
      callSid: sandboxCallSid,
      to: normalizedE164,
      from: config.twilioPhoneNumber,
      twimlUrl: outboundTwimlUrl,
      message:
        'Outbound trigger verified in Sandbox Preview mode. Configure live TWILIO_ACCOUNT_SID & TWILIO_AUTH_TOKEN to place live PSTN calls, or click Start Browser Voice Call to speak with Clara immediately.',
    });
  });

  app.post('/api/reset-demo', (_req: Request, res: Response) => {
    const fresh = store.reset();
    hub.broadcastDashboard({
      type: 'store_updated',
      store: fresh,
    });
    res.json({ ok: true, store: fresh });
  });

  // Serve built React frontend in production
  const distWebDir = path.resolve(process.cwd(), 'dist', 'web');
  if (fs.existsSync(distWebDir)) {
    app.use(express.static(distWebDir));
    app.get('*', (req: Request, res: Response, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/twiml')) {
        next();
        return;
      }
      res.sendFile(path.join(distWebDir, 'index.html'));
    });
  }

  // ---------------------------------------------------------------------------
  // HTTP + Dual WebSocket Upgrade Server (/ws/conversation-relay & /ws/dashboard)
  // ---------------------------------------------------------------------------
  const server = http.createServer(app);
  const relayWss = new WebSocketServer({ noServer: true });
  const dashboardWss = new WebSocketServer({ noServer: true });

  relayWss.on('connection', (ws) => {
    hub.handleConversationRelayConnection(ws);
  });

  dashboardWss.on('connection', (ws) => {
    hub.registerDashboardClient(ws);
  });

  server.on('upgrade', (req, socket, head) => {
    const pathname = (req.url || '').split('?')[0];

    if (pathname === '/ws/conversation-relay') {
      if (!hub.validateTwilioWsUpgrade(req)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      relayWss.handleUpgrade(req, socket, head, (ws) => {
        relayWss.emit('connection', ws, req);
      });
      return;
    }

    if (pathname === '/ws/dashboard') {
      dashboardWss.handleUpgrade(req, socket, head, (ws) => {
        dashboardWss.emit('connection', ws, req);
      });
      return;
    }

    socket.destroy();
  });

  const start = (portOverride?: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const listenPort = portOverride ?? config.port;
      server.once('error', reject);
      server.listen(listenPort, () => {
        const addr = server.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;
        resolve(actualPort);
      });
    });

  const stop = (): Promise<void> =>
    new Promise((resolve) => {
      for (const client of relayWss.clients) client.terminate();
      for (const client of dashboardWss.clients) client.terminate();
      relayWss.close();
      dashboardWss.close();
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
    });

  return { app, server, store, hub, config, start, stop };
}
