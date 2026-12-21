import twilio from 'twilio';
import { AppConfig, resolveWsRelayUrl } from './config.js';

export interface BuildTwimlOptions {
  direction: 'inbound' | 'outbound';
  callerPhone?: string;
  baseUrlOverride?: string;
}

export function buildConversationRelayTwiml(
  config: AppConfig,
  options: BuildTwimlOptions
): string {
  const VoiceResponse = twilio.twiml.VoiceResponse;
  const response = new VoiceResponse();

  const effectiveBaseUrl = (options.baseUrlOverride || config.publicBaseUrl).replace(
    /\/+$/,
    ''
  );
  const wsUrl = resolveWsRelayUrl(effectiveBaseUrl);
  const connectActionUrl = `${effectiveBaseUrl}/twiml/connect-action`;

  const welcomeGreeting =
    options.direction === 'outbound'
      ? 'Hi there! This is Clara calling live from RelayDesk AI on Twilio ConversationRelay. Ask me for an urgent dental or medical slot today, or interrupt me mid-sentence to test live barge-in.'
      : 'Northstar Clinic dispatch, this is Clara. How can I help you today?';

  const connect = response.connect({
    action: connectActionUrl,
  });

  const relay = connect.conversationRelay({
    url: wsUrl,
    welcomeGreeting,
    welcomeGreetingInterruptible: 'any',
    language: 'en-US',
    ttsProvider: config.twilioTtsProvider,
    voice: config.twilioTtsVoice,
    transcriptionProvider: config.twilioSttProvider,
    speechModel: config.twilioSttModel,
    interruptible: 'true',
    interruptSensitivity: 'medium',
    dtmfDetection: true,
    hints:
      'RelayDesk,Northstar Clinic,Dr. Maya Lin,Dr. Marcus Vance,Elena Rostova,crown,toothache,urgent care,reschedule',
  });

  relay.parameter({
    name: 'dispatchDirection',
    value: options.direction,
  });

  if (options.callerPhone) {
    relay.parameter({
      name: 'callerPhone',
      value: options.callerPhone,
    });
  }

  return response.toString();
}

export interface ConnectActionPayload {
  CallSid?: string;
  SessionId?: string;
  SessionStatus?: string;
  HandoffData?: string;
  ErrorCode?: string;
  ErrorMessage?: string;
}

export function buildConnectActionTwiml(
  config: AppConfig,
  payload: ConnectActionPayload
): string {
  const VoiceResponse = twilio.twiml.VoiceResponse;
  const response = new VoiceResponse();

  if (payload.HandoffData) {
    try {
      const parsed = JSON.parse(payload.HandoffData) as {
        reasonCode?: string;
        targetDepartment?: string;
        handoffNumber?: string;
      };
      if (parsed.reasonCode === 'urgent-escalation' || parsed.reasonCode === 'live-agent-handoff') {
        const dialTarget = parsed.handoffNumber || config.onCallEscalationNumber;
        response.say(
          'Priority clinical handoff active. Bridging your call to the on-call triage nurse immediately.'
        );
        response.dial(dialTarget);
        return response.toString();
      }
    } catch {
      // Fall through to clean hangup if HandoffData is malformed
    }
  }

  response.hangup();
  return response.toString();
}
