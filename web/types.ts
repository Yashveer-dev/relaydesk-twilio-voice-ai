export interface AppointmentSlot {
  slotId: string;
  day: 'Today' | 'Tomorrow';
  time: string;
  timeLabel: string;
  period: 'morning' | 'afternoon';
  clinician: string;
  specialty: 'dental' | 'urgent-care' | 'general';
  specialtyLabel: string;
  durationMinutes: number;
  status: 'OPEN' | 'BOOKED';
  bookedBy?: string;
  bookedPhone?: string;
  confirmationCode?: string;
}

export interface BookingRecord {
  confirmationCode: string;
  slotId: string;
  callerPhone: string;
  callerName: string;
  clinician: string;
  timeLabel: string;
  specialtyLabel: string;
  reason: string;
  smsSid: string;
  smsStatus: 'sent' | 'simulated-sandbox';
  createdAt: string;
}

export interface SmsReceipt {
  smsSid: string;
  to: string;
  from: string;
  body: string;
  status: 'sent' | 'simulated-sandbox';
  createdAt: string;
}

export interface UrgentEscalationRecord {
  escalationId: string;
  callSid: string;
  callerPhone: string;
  callerName: string;
  severity: 'CRITICAL' | 'HIGH';
  symptomSummary: string;
  targetDepartment: string;
  handoffNumber: string;
  status: 'BRIDGING_ON_CALL' | 'PAGED';
  createdAt: string;
}

export interface ToolReceipt {
  id: string;
  callSid: string;
  toolName: string;
  args: Record<string, unknown>;
  result: Record<string, unknown>;
  durationMs: number;
  timestamp: string;
}

export interface StoreSnapshot {
  slots: AppointmentSlot[];
  bookings: BookingRecord[];
  smsOutbox: SmsReceipt[];
  escalations: UrgentEscalationRecord[];
  toolReceipts: ToolReceipt[];
  metrics: {
    totalCallsHandled: number;
    totalTurnsCompleted: number;
    totalInterruptsHandled: number;
    avgTurnLatencyMs: number;
  };
}

export interface TranscriptItem {
  id: string;
  role: 'caller' | 'agent' | 'system';
  text: string;
  droppedText?: string;
  interruptedAfterMs?: number;
  latencyMs?: number;
  timestamp: string;
}

export interface ActiveCallView {
  callSid: string;
  sessionId: string;
  from: string;
  to: string;
  direction: string;
  status: 'ACTIVE' | 'SPEAKING' | 'INTERRUPTED' | 'HANDOFF' | 'ENDED';
  startedAt: string;
  lastLatencyMs: number;
  turnCount: number;
  interruptCount: number;
  transcript: TranscriptItem[];
}

export interface SystemMetadata {
  twilioPhoneNumber: string;
  onCallEscalationNumber: string;
  wsRelayUrl: string;
  ttsProvider: string;
  ttsVoice: string;
  sttProvider: string;
  sttModel: string;
  liveTwilioConfigured: boolean;
  liveGeminiConfigured: boolean;
  llmEngine: string;
  passcodeRequired: boolean;
  sampleTwiml: string;
}

export interface WireFrameLog {
  id: string;
  direction: 'INBOUND_FROM_TWILIO' | 'OUTBOUND_TO_TWILIO';
  payload: Record<string, unknown>;
  timestamp: string;
}
