import 'dotenv/config';
import path from 'node:path';

export interface AppConfig {
  port: number;
  publicBaseUrl: string;
  twilioAccountSid: string;
  twilioAuthToken: string;
  twilioPhoneNumber: string;
  twilioValidateSignature: boolean;
  twilioTtsProvider: string;
  twilioTtsVoice: string;
  twilioSttProvider: string;
  twilioSttModel: string;
  onCallEscalationNumber: string;
  judgeCallPasscode: string;
  judgeCallRateLimitPerHour: number;
  geminiApiKey: string;
  geminiModel: string;
  openaiApiKey: string;
  storeFilePath: string;
  tokenStreamDelayMs: number;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const port = Number(process.env.PORT || 3000);
  const publicBaseUrl = (
    process.env.PUBLIC_BASE_URL || `http://localhost:${port}`
  ).replace(/\/+$/, '');

  return {
    port,
    publicBaseUrl,
    twilioAccountSid: process.env.TWILIO_ACCOUNT_SID || '',
    twilioAuthToken: process.env.TWILIO_AUTH_TOKEN || '',
    twilioPhoneNumber: process.env.TWILIO_PHONE_NUMBER || '+18445550199',
    twilioValidateSignature: process.env.TWILIO_VALIDATE_SIGNATURE === 'true',
    twilioTtsProvider: process.env.TWILIO_TTS_PROVIDER || 'ElevenLabs',
    twilioTtsVoice: process.env.TWILIO_TTS_VOICE || 'UgBBYS2sOqTuMpoF3BR0',
    twilioSttProvider: process.env.TWILIO_STT_PROVIDER || 'Deepgram',
    twilioSttModel: process.env.TWILIO_STT_MODEL || 'nova-3-general',
    onCallEscalationNumber: process.env.ON_CALL_ESCALATION_NUMBER || '+18445550111',
    judgeCallPasscode: process.env.JUDGE_CALL_PASSCODE ?? '',
    judgeCallRateLimitPerHour: Number(process.env.JUDGE_CALL_RATE_LIMIT_PER_HOUR || 10),
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    openaiApiKey: process.env.OPENAI_API_KEY || '',
    storeFilePath: path.resolve(process.cwd(), 'data', 'relaydesk-store.json'),
    tokenStreamDelayMs: Number(process.env.TOKEN_STREAM_DELAY_MS || 28),
    ...overrides,
  };
}

export function hasLiveTwilioCredentials(config: AppConfig): boolean {
  return (
    config.twilioAccountSid.startsWith('AC') &&
    !config.twilioAccountSid.includes('xxxx') &&
    config.twilioAuthToken.length >= 16 &&
    config.twilioAuthToken !== 'your_twilio_auth_token_here'
  );
}

export function hasLiveGeminiKey(config: AppConfig): boolean {
  return (
    Boolean(config.geminiApiKey) &&
    config.geminiApiKey.length > 20 &&
    config.geminiApiKey !== 'your_gemini_api_key_here'
  );
}

export function resolveWsRelayUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  if (clean.startsWith('https://')) {
    return `${clean.replace(/^https:\/\//, 'wss://')}/ws/conversation-relay`;
  }
  if (clean.startsWith('http://')) {
    // Note: Twilio ConversationRelay requires wss:// in TwiML attributes
    return `${clean.replace(/^http:\/\//, 'wss://')}/ws/conversation-relay`;
  }
  if (clean.startsWith('wss://') || clean.startsWith('ws://')) {
    return `${clean.replace(/^ws:\/\//, 'wss://')}/ws/conversation-relay`;
  }
  return `wss://${clean}/ws/conversation-relay`;
}
