import crypto from 'node:crypto';
import twilio from 'twilio';
import { AppConfig, hasLiveTwilioCredentials } from './config.js';
import { RelayDeskStore, ToolReceipt, normalizePhone } from './store.js';

export interface HandoffDirective {
  reasonCode: 'urgent-escalation' | 'live-agent-handoff';
  escalationId: string;
  severity: 'CRITICAL' | 'HIGH';
  symptomSummary: string;
  targetDepartment: string;
  handoffNumber: string;
}

export interface ToolExecutionContext {
  callSid: string;
  callerPhone: string;
  onToolExecuted?: (receipt: ToolReceipt) => void;
  onHandoffRequested?: (directive: HandoffDirective) => void;
}

export class RelayDeskToolkit {
  private config: AppConfig;
  private store: RelayDeskStore;

  constructor(config: AppConfig, store: RelayDeskStore) {
    this.config = config;
    this.store = store;
  }

  private emitReceipt(
    ctx: ToolExecutionContext,
    toolName: ToolReceipt['toolName'],
    args: Record<string, unknown>,
    result: Record<string, unknown>,
    startedAt: number
  ): void {
    const receipt: ToolReceipt = {
      id: `TR-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      callSid: ctx.callSid,
      toolName,
      args,
      result,
      durationMs: Math.max(2, Math.round(performance.now() - startedAt)),
      timestamp: new Date().toISOString(),
    };
    this.store.recordToolReceipt(receipt);
    ctx.onToolExecuted?.(receipt);
  }

  public async lookupCallerHistory(
    args: { phone?: string },
    ctx: ToolExecutionContext
  ): Promise<Record<string, unknown>> {
    const started = performance.now();
    const targetPhone = normalizePhone(args.phone || ctx.callerPhone);
    const profile = this.store.lookupCaller(targetPhone);

    const result: Record<string, unknown> = {
      found: profile.isReturning,
      phone: profile.phone,
      callerName: profile.name,
      lastVisit: profile.lastVisit,
      preferredClinician: profile.preferredClinician,
      clinicalNotes: profile.clinicalNotes,
      insurancePlan: profile.insurancePlan,
    };

    this.emitReceipt(ctx, 'lookupCallerHistory', { phone: targetPhone }, result, started);
    return result;
  }

  public async findOpenAppointmentSlots(
    args: {
      specialty?: string;
      dayPreference?: string;
      timePreference?: string;
    },
    ctx: ToolExecutionContext
  ): Promise<Record<string, unknown>> {
    const started = performance.now();
    const matches = this.store.findOpenSlots(args).slice(0, 6);

    const result: Record<string, unknown> = {
      availableCount: matches.length,
      slots: matches.map((s) => ({
        slotId: s.slotId,
        timeLabel: s.timeLabel,
        clinician: s.clinician,
        specialtyLabel: s.specialtyLabel,
        durationMinutes: s.durationMinutes,
      })),
    };

    this.emitReceipt(ctx, 'findOpenAppointmentSlots', { ...args }, result, started);
    return result;
  }

  public async confirmBookingAndSendSms(
    args: {
      slotId: string;
      callerPhone?: string;
      callerName?: string;
      reason?: string;
    },
    ctx: ToolExecutionContext
  ): Promise<Record<string, unknown>> {
    const started = performance.now();
    const targetPhone = normalizePhone(args.callerPhone || ctx.callerPhone);
    const snapshot = this.store.getSnapshot();
    const targetSlot = snapshot.slots.find(
      (s) => s.slotId.toUpperCase() === (args.slotId || '').trim().toUpperCase()
    );

    if (!targetSlot) {
      const errResult = { ok: false, error: `Unknown slotId ${args.slotId}` };
      this.emitReceipt(ctx, 'confirmBookingAndSendSms', { ...args }, errResult, started);
      return errResult;
    }

    if (targetSlot.status === 'BOOKED') {
      const errResult = {
        ok: false,
        error: `${targetSlot.timeLabel} is already booked. Offer another open slot.`,
      };
      this.emitReceipt(ctx, 'confirmBookingAndSendSms', { ...args }, errResult, started);
      return errResult;
    }

    const profile = this.store.lookupCaller(targetPhone);
    const resolvedName =
      args.callerName && args.callerName.trim()
        ? args.callerName.trim()
        : profile.isReturning
          ? profile.name
          : 'Verified Caller';

    let smsSid = `SM${crypto.randomBytes(12).toString('hex')}`;
    let smsStatus: 'sent' | 'simulated-sandbox' = 'simulated-sandbox';

    const smsTemplate = `Northstar Clinic (RelayDesk AI): Confirmed ${targetSlot.timeLabel} with ${targetSlot.clinician}. Confirmation: {{CODE}}. Reply HELP or RESCHEDULE anytime.`;

    // Pre-book in persistent store first to acquire the exact confirmation code
    const booked = this.store.bookSlot({
      slotId: targetSlot.slotId,
      callerPhone: targetPhone,
      callerName: resolvedName,
      reason: args.reason || targetSlot.specialtyLabel,
      smsSid,
      smsStatus,
      fromNumber: this.config.twilioPhoneNumber,
      smsBody: smsTemplate,
    });

    if (!booked.ok) {
      const errResult = { ok: false, error: booked.error };
      this.emitReceipt(ctx, 'confirmBookingAndSendSms', { ...args }, errResult, started);
      return errResult;
    }

    const finalSmsBody = smsTemplate.replace('{{CODE}}', booked.booking.confirmationCode);

    if (hasLiveTwilioCredentials(this.config)) {
      try {
        const client = twilio(this.config.twilioAccountSid, this.config.twilioAuthToken);
        const message = await client.messages.create({
          to: targetPhone,
          from: this.config.twilioPhoneNumber,
          body: finalSmsBody,
        });
        smsSid = message.sid;
        smsStatus = 'sent';
      } catch {
        // Keep simulated-sandbox status if trial account cannot text unverified recipient
        smsStatus = 'simulated-sandbox';
      }
    }

    const result: Record<string, unknown> = {
      ok: true,
      confirmationCode: booked.booking.confirmationCode,
      slotId: booked.slot.slotId,
      timeLabel: booked.slot.timeLabel,
      clinician: booked.slot.clinician,
      callerName: booked.booking.callerName,
      smsDispatchedTo: targetPhone,
      smsSid,
      smsStatus,
    };

    this.emitReceipt(ctx, 'confirmBookingAndSendSms', { ...args }, result, started);
    return result;
  }

  public async routeUrgentEscalation(
    args: {
      severity?: 'CRITICAL' | 'HIGH';
      symptomSummary: string;
      targetDepartment?: string;
      callerName?: string;
    },
    ctx: ToolExecutionContext
  ): Promise<Record<string, unknown>> {
    const started = performance.now();
    const profile = this.store.lookupCaller(ctx.callerPhone);
    const severity = args.severity === 'HIGH' ? 'HIGH' : 'CRITICAL';
    const targetDepartment = args.targetDepartment || 'On-Call Triage Nurse Desk';

    const record = this.store.recordEscalation({
      callSid: ctx.callSid,
      callerPhone: ctx.callerPhone,
      callerName: args.callerName || (profile.isReturning ? profile.name : 'Caller'),
      severity,
      symptomSummary: args.symptomSummary || 'Urgent clinical triage requested by caller',
      targetDepartment,
      handoffNumber: this.config.onCallEscalationNumber,
    });

    const directive: HandoffDirective = {
      reasonCode: 'urgent-escalation',
      escalationId: record.escalationId,
      severity: record.severity,
      symptomSummary: record.symptomSummary,
      targetDepartment: record.targetDepartment,
      handoffNumber: record.handoffNumber,
    };
    ctx.onHandoffRequested?.(directive);

    const result: Record<string, unknown> = {
      ok: true,
      escalationId: record.escalationId,
      severity: record.severity,
      targetDepartment: record.targetDepartment,
      handoffNumber: record.handoffNumber,
      conversationRelayAction: 'END_AND_DIAL_HANDOFF',
    };

    this.emitReceipt(ctx, 'routeUrgentEscalation', { ...args }, result, started);
    return result;
  }
}
