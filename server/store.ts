import fs from 'node:fs';
import path from 'node:path';

export interface CallerProfile {
  phone: string;
  name: string;
  isReturning: boolean;
  lastVisit: string;
  preferredClinician: string;
  clinicalNotes: string;
  insurancePlan: string;
}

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
  toolName:
    | 'lookupCallerHistory'
    | 'findOpenAppointmentSlots'
    | 'confirmBookingAndSendSms'
    | 'routeUrgentEscalation';
  args: Record<string, unknown>;
  result: Record<string, unknown>;
  durationMs: number;
  timestamp: string;
}

export interface StoreData {
  callers: Record<string, CallerProfile>;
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

export function normalizePhone(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '+14155550142';
  if (trimmed.startsWith('client:') || trimmed.startsWith('browser:')) {
    return '+14155550142';
  }
  const digits = trimmed.replace(/[^\d+]/g, '');
  if (!digits) return '+14155550142';
  if (digits.startsWith('+')) return digits;
  if (digits.length === 10) return `+1${digits}`;
  return `+${digits}`;
}

export function createInitialSeedData(): StoreData {
  return {
    callers: {
      '+14155550142': {
        phone: '+14155550142',
        name: 'Jordan Alvarez',
        isReturning: true,
        lastVisit: '2026-08-14',
        preferredClinician: 'Dr. Maya Lin, DDS',
        clinicalNotes: 'Molar #14 temporary crown check due; Penicillin allergy on file',
        insurancePlan: 'Delta Dental Premier',
      },
      '+13125550188': {
        phone: '+13125550188',
        name: 'Priya Ramanathan',
        isReturning: true,
        lastVisit: '2026-10-03',
        preferredClinician: 'Dr. Marcus Vance, MD',
        clinicalNotes: 'Seasonal asthma & rapid strep/ respiratory history',
        insurancePlan: 'BlueCross PPO',
      },
      '+16465550193': {
        phone: '+16465550193',
        name: 'Marcus Sterling',
        isReturning: true,
        lastVisit: '2026-11-19',
        preferredClinician: 'Elena Rostova, NP',
        clinicalNotes: 'Post-sprain mobility follow-up',
        insurancePlan: 'Aetna Choice POS',
      },
    },
    slots: [
      {
        slotId: 'SLOT-101',
        day: 'Today',
        time: '2:30 PM',
        timeLabel: 'Today at 2:30 PM',
        period: 'afternoon',
        clinician: 'Dr. Maya Lin, DDS',
        specialty: 'dental',
        specialtyLabel: 'Emergency Dental & Crown Care',
        durationMinutes: 25,
        status: 'OPEN',
      },
      {
        slotId: 'SLOT-102',
        day: 'Today',
        time: '4:15 PM',
        timeLabel: 'Today at 4:15 PM',
        period: 'afternoon',
        clinician: 'Dr. Maya Lin, DDS',
        specialty: 'dental',
        specialtyLabel: 'Emergency Dental & Crown Care',
        durationMinutes: 25,
        status: 'OPEN',
      },
      {
        slotId: 'SLOT-103',
        day: 'Today',
        time: '3:00 PM',
        timeLabel: 'Today at 3:00 PM',
        period: 'afternoon',
        clinician: 'Dr. Marcus Vance, MD',
        specialty: 'urgent-care',
        specialtyLabel: 'Same-Day Urgent Care',
        durationMinutes: 20,
        status: 'OPEN',
      },
      {
        slotId: 'SLOT-104',
        day: 'Today',
        time: '5:10 PM',
        timeLabel: 'Today at 5:10 PM',
        period: 'afternoon',
        clinician: 'Elena Rostova, NP',
        specialty: 'urgent-care',
        specialtyLabel: 'Same-Day Urgent Care & Triage',
        durationMinutes: 20,
        status: 'OPEN',
      },
      {
        slotId: 'SLOT-105',
        day: 'Tomorrow',
        time: '9:15 AM',
        timeLabel: 'Tomorrow at 9:15 AM',
        period: 'morning',
        clinician: 'Dr. Maya Lin, DDS',
        specialty: 'dental',
        specialtyLabel: 'Dental Exam & Crown Repair',
        durationMinutes: 30,
        status: 'OPEN',
      },
      {
        slotId: 'SLOT-106',
        day: 'Tomorrow',
        time: '11:00 AM',
        timeLabel: 'Tomorrow at 11:00 AM',
        period: 'morning',
        clinician: 'Dr. Marcus Vance, MD',
        specialty: 'urgent-care',
        specialtyLabel: 'Urgent Care & Lab Review',
        durationMinutes: 20,
        status: 'OPEN',
      },
      {
        slotId: 'SLOT-107',
        day: 'Tomorrow',
        time: '1:45 PM',
        timeLabel: 'Tomorrow at 1:45 PM',
        period: 'afternoon',
        clinician: 'Elena Rostova, NP',
        specialty: 'general',
        specialtyLabel: 'General Clinic Follow-Up',
        durationMinutes: 20,
        status: 'BOOKED',
        bookedBy: 'Claire Bennett',
        bookedPhone: '+12065550174',
        confirmationCode: 'RD-7814',
      },
      {
        slotId: 'SLOT-108',
        day: 'Tomorrow',
        time: '3:30 PM',
        timeLabel: 'Tomorrow at 3:30 PM',
        period: 'afternoon',
        clinician: 'Dr. Maya Lin, DDS',
        specialty: 'dental',
        specialtyLabel: 'Emergency Dental & Crown Care',
        durationMinutes: 25,
        status: 'OPEN',
      },
    ],
    bookings: [
      {
        confirmationCode: 'RD-7814',
        slotId: 'SLOT-107',
        callerPhone: '+12065550174',
        callerName: 'Claire Bennett',
        clinician: 'Elena Rostova, NP',
        timeLabel: 'Tomorrow at 1:45 PM',
        specialtyLabel: 'General Clinic Follow-Up',
        reason: 'Blood pressure medication refill & check',
        smsSid: 'SM8820194471a0e4b912c7001',
        smsStatus: 'simulated-sandbox',
        createdAt: new Date(Date.now() - 1000 * 60 * 42).toISOString(),
      },
    ],
    smsOutbox: [
      {
        smsSid: 'SM8820194471a0e4b912c7001',
        to: '+12065550174',
        from: '+18445550199',
        body: 'Northstar Clinic (RelayDesk AI): Confirmed Tomorrow at 1:45 PM with Elena Rostova, NP. Code: RD-7814. Reply RESCHEDULE anytime.',
        status: 'simulated-sandbox',
        createdAt: new Date(Date.now() - 1000 * 60 * 42).toISOString(),
      },
    ],
    escalations: [],
    toolReceipts: [],
    metrics: {
      totalCallsHandled: 14,
      totalTurnsCompleted: 52,
      totalInterruptsHandled: 9,
      avgTurnLatencyMs: 384,
    },
  };
}

export class RelayDeskStore {
  private filePath: string;
  private data: StoreData;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.data = this.loadOrSeed();
  }

  private loadOrSeed(): StoreData {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw) as StoreData;
        if (parsed && Array.isArray(parsed.slots) && parsed.callers) {
          return parsed;
        }
      }
    } catch {
      // Fallback to fresh seed if corrupted
    }
    const seeded = createInitialSeedData();
    this.persist(seeded);
    return seeded;
  }

  private persist(nextData: StoreData = this.data): void {
    this.data = nextData;
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpFile = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(this.data, null, 2), 'utf-8');
    fs.renameSync(tmpFile, this.filePath);
  }

  public reset(): StoreData {
    const seeded = createInitialSeedData();
    this.persist(seeded);
    return this.getSnapshot();
  }

  public getSnapshot(): StoreData {
    return JSON.parse(JSON.stringify(this.data)) as StoreData;
  }

  public lookupCaller(rawPhone: string): CallerProfile {
    const phone = normalizePhone(rawPhone);
    const existing = this.data.callers[phone];
    if (existing) {
      return { ...existing };
    }
    return {
      phone,
      name: 'New Caller',
      isReturning: false,
      lastVisit: 'First-time caller',
      preferredClinician: 'Any available clinician',
      clinicalNotes: 'No prior chart notes on file',
      insurancePlan: 'Verify at check-in',
    };
  }

  public findOpenSlots(filters: {
    specialty?: string;
    dayPreference?: string;
    timePreference?: string;
  }): AppointmentSlot[] {
    const spec = (filters.specialty || '').toLowerCase();
    const dayPref = (filters.dayPreference || '').toLowerCase();
    const timePref = (filters.timePreference || '').toLowerCase();

    let open = this.data.slots.filter((s) => s.status === 'OPEN');

    if (spec.includes('dent') || spec.includes('tooth') || spec.includes('crown')) {
      const dental = open.filter((s) => s.specialty === 'dental');
      if (dental.length > 0) open = dental;
    } else if (
      spec.includes('urgent') ||
      spec.includes('doctor') ||
      spec.includes('medical') ||
      spec.includes('throat') ||
      spec.includes('fever')
    ) {
      const urgent = open.filter((s) => s.specialty === 'urgent-care');
      if (urgent.length > 0) open = urgent;
    }

    if (dayPref.includes('today')) {
      const todaySlots = open.filter((s) => s.day === 'Today');
      if (todaySlots.length > 0) open = todaySlots;
    } else if (dayPref.includes('tomorrow')) {
      const tomorrowSlots = open.filter((s) => s.day === 'Tomorrow');
      if (tomorrowSlots.length > 0) open = tomorrowSlots;
    }

    if (timePref.includes('morn') || timePref.includes('am') || timePref.includes('early')) {
      const morning = open.filter((s) => s.period === 'morning');
      if (morning.length > 0) open = morning;
    } else if (
      timePref.includes('after') ||
      timePref.includes('pm') ||
      timePref.includes('late') ||
      timePref.includes('4')
    ) {
      const afternoon = open.filter((s) => s.period === 'afternoon');
      if (afternoon.length > 0) open = afternoon;
    }

    return open.map((s) => ({ ...s }));
  }

  public bookSlot(params: {
    slotId: string;
    callerPhone: string;
    callerName: string;
    reason: string;
    smsSid: string;
    smsStatus: 'sent' | 'simulated-sandbox';
    fromNumber: string;
    smsBody: string;
  }): { ok: true; booking: BookingRecord; slot: AppointmentSlot } | { ok: false; error: string } {
    const normalizedId = params.slotId.trim().toUpperCase();
    const slot = this.data.slots.find((s) => s.slotId.toUpperCase() === normalizedId);
    if (!slot) {
      return { ok: false, error: `Slot ${params.slotId} was not found.` };
    }
    if (slot.status === 'BOOKED') {
      return {
        ok: false,
        error: `Slot ${slot.slotId} (${slot.timeLabel}) is already booked. Please select another open slot.`,
      };
    }

    const phone = normalizePhone(params.callerPhone);
    const existingCaller = this.data.callers[phone];
    const resolvedName =
      params.callerName && params.callerName !== 'New Caller'
        ? params.callerName
        : existingCaller?.name || 'Verified Caller';

    const randomDigits = Math.floor(1000 + Math.random() * 9000);
    const confirmationCode = `RD-${randomDigits}`;
    const nowIso = new Date().toISOString();

    slot.status = 'BOOKED';
    slot.bookedBy = resolvedName;
    slot.bookedPhone = phone;
    slot.confirmationCode = confirmationCode;

    if (!existingCaller) {
      this.data.callers[phone] = {
        phone,
        name: resolvedName,
        isReturning: true,
        lastVisit: 'Scheduled via RelayDesk Voice AI',
        preferredClinician: slot.clinician,
        clinicalNotes: params.reason,
        insurancePlan: 'Verify at check-in',
      };
    }

    const booking: BookingRecord = {
      confirmationCode,
      slotId: slot.slotId,
      callerPhone: phone,
      callerName: resolvedName,
      clinician: slot.clinician,
      timeLabel: slot.timeLabel,
      specialtyLabel: slot.specialtyLabel,
      reason: params.reason || slot.specialtyLabel,
      smsSid: params.smsSid,
      smsStatus: params.smsStatus,
      createdAt: nowIso,
    };

    const smsReceipt: SmsReceipt = {
      smsSid: params.smsSid,
      to: phone,
      from: params.fromNumber,
      body: params.smsBody.replace('{{CODE}}', confirmationCode),
      status: params.smsStatus,
      createdAt: nowIso,
    };

    this.data.bookings.unshift(booking);
    this.data.smsOutbox.unshift(smsReceipt);
    this.persist();

    return { ok: true, booking, slot: { ...slot } };
  }

  public recordEscalation(params: {
    callSid: string;
    callerPhone: string;
    callerName: string;
    severity: 'CRITICAL' | 'HIGH';
    symptomSummary: string;
    targetDepartment: string;
    handoffNumber: string;
  }): UrgentEscalationRecord {
    const escalationId = `ESC-${Math.floor(1000 + Math.random() * 9000)}`;
    const record: UrgentEscalationRecord = {
      escalationId,
      callSid: params.callSid,
      callerPhone: normalizePhone(params.callerPhone),
      callerName: params.callerName || 'Caller',
      severity: params.severity,
      symptomSummary: params.symptomSummary,
      targetDepartment: params.targetDepartment,
      handoffNumber: params.handoffNumber,
      status: 'BRIDGING_ON_CALL',
      createdAt: new Date().toISOString(),
    };
    this.data.escalations.unshift(record);
    this.persist();
    return record;
  }

  public recordToolReceipt(receipt: ToolReceipt): void {
    this.data.toolReceipts.unshift(receipt);
    if (this.data.toolReceipts.length > 50) {
      this.data.toolReceipts = this.data.toolReceipts.slice(0, 50);
    }
    this.persist();
  }

  public recordCallStarted(): void {
    this.data.metrics.totalCallsHandled += 1;
    this.persist();
  }

  public recordTurnLatency(latencyMs: number): void {
    const prevCount = this.data.metrics.totalTurnsCompleted;
    const prevAvg = this.data.metrics.avgTurnLatencyMs;
    const nextCount = prevCount + 1;
    this.data.metrics.totalTurnsCompleted = nextCount;
    this.data.metrics.avgTurnLatencyMs = Math.round(
      (prevAvg * prevCount + latencyMs) / nextCount
    );
    this.persist();
  }

  public recordInterrupt(): void {
    this.data.metrics.totalInterruptsHandled += 1;
    this.persist();
  }
}
