/**
 * Monthly payroll report — the Planday half, assembled. PURE: no database,
 * no Planday calls; lib/payroll/load.ts gathers the inputs (Objective I:
 * people are paid right, and the accountant gets every fact in one place).
 *
 * Rules, in one place:
 *
 *   HOURS AND PAY — per shift via payrollTotals (lib/planday-payroll.ts):
 *     paid hours = end − start − unpaid breaks; pay = Planday's salary plus
 *     the (negative) unpaid-break amounts = paid hours × rate. Approved
 *     shifts only (load.ts asks for shiftStatus=Approved). Rows are deduped
 *     by shift id and kept to dates inside the period.
 *   HOURLY vs SALARIED — from each shift's wage.type: /hour/i is hourly,
 *     /salary|month/i is salaried, anything else (e.g. a per-shift wage) is
 *     neither and gets a warning. hourlyRate is the rate on their latest
 *     hourly shift; a rate change inside the period is warned about.
 *   SICKNESS — absence records that aren't "Declined", one SickDay per
 *     registration dated inside the period whose ABSENCE ACCOUNT NAME
 *     contains "sick" (case-insensitive — "Sick", "Sick Unpaid", "Sick -
 *     paid"; the shared isSickName rule). Pending records count (sickness
 *     gets recorded before it's approved) but are warned about. ALSO rota
 *     shifts whose SHIFT TYPE name contains "sick" — the team often marks a
 *     sick day by changing the shift's type rather than raising an absence
 *     (Tommy, Oct 2026, was missed). One day per person per date either way;
 *     a shift's hours are its rota length when it has times.
 *   JOINERS — Planday hire date (hiredFrom, or hiredDate as the list
 *     endpoint names it) inside the period, active or deactivated.
 *   LEAVERS — deactivated Planday employees whose deactivation date is
 *     inside the period. The date is read from the first of
 *     LEAVER_DATE_FIELDS present; Planday's field name is unverified, so a
 *     deactivated employee with none of them is warned about, not dropped
 *     silently.
 *   HOLIDAY — Planday books holiday as absence records against each
 *     person's holiday accrual account ("Standard Hourly Accrual", "Fixed
 *     Full Time", …): any absence account that isn't a sickness / leave
 *     reason (the shared isAbsenceReasonName rule, as lib/holiday-summary.ts
 *     uses). APPROVED records only — a pending holiday request is warned
 *     about, not paid. Hours are the registration's Hours cost; pay is those
 *     hours × the person's hourly rate (Graeme, 2026-10-27: "it hasn't
 *     included holiday hours, which obviously we need to pay for").
 *   OFFICE WORK — a shift whose Planday position sits in a section that
 *     isn't Production (media, maintenance, planning, meetings…) is office
 *     work, shown below the line (Graeme, 2026-10-27). Shifts with no
 *     position, or a position with no section, count as production; the
 *     unsectioned positions are warned about so they can be put in a section.
 *   CONTRACTED HOURS — chooseContractedHours (lib/contracted-hours.ts), the
 *     same source order as "Hours vs contract": issued in-app contract →
 *     Planday contract rule → uploaded old contract.
 *   CONTRACTED DAYS — nothing in the app records days a week, so it's read
 *     off the Planday contract rule's name or description when it states
 *     one ("5 days, 41.25 hours"); otherwise null.
 */
import { payrollTotals } from "../planday-payroll";
import { chooseContractedHours, type ContractHoursCandidates } from "../contracted-hours";
import { isAbsenceReasonName, isSickName } from "../../services/attendance-classify";
import type { PlandayPayrollBreak } from "../team-efficiency";
import type { PayPeriod } from "./period";
import { addDaysIso, estimateSsp } from "./ssp";

// ── Output ────────────────────────────────────────────────────────────────

export interface OfficeWork {
  /** The Planday position, e.g. "Media". */
  work: string;
  hours: number;
  pay: number;
}

export interface PayrollPerson {
  plandayEmployeeId: number;
  appUserId: number | null;
  name: string;
  /** Everything: production + office + holiday. */
  hours: number;
  shifts: number;
  hourlyRate: number | null;
  salaried: boolean;
  /** Everything: production + office + holiday. */
  grossPay: number;
  productionHours: number;
  productionPay: number;
  /** Below the line: shifts in a non-production Planday section. */
  officeHours: number;
  officePay: number;
  office: OfficeWork[];
  /** Hours worked (production + office, not holiday) at each hourly rate,
   *  lowest first — more than one only when the rate changed in the period.
   *  The accountant records these hours against these rates. */
  hoursByRate?: Array<{ rate: number; hours: number; pay: number }>;
  holidayHours: number;
  /** holidayHours × hourlyRate; null when there's no hourly rate to use. */
  holidayPay: number | null;
  contractHoursPerWeek: number | null;
  contractDaysPerWeek: number | null;
}

export interface SickDay {
  plandayEmployeeId: number;
  name: string;
  date: string;
  hours: number | null;
  /** Estimated SSP for the day (ssp.ts); null = couldn't be estimated. */
  ssp: number | null;
  contractHoursPerWeek: number | null;
  contractDaysPerWeek: number | null;
}

export interface StaffChange {
  plandayEmployeeId: number;
  appUserId: number | null;
  name: string;
  date: string;
}

/** One person's SSP estimate for the period — for the accountant to check. */
export interface SspSummary {
  plandayEmployeeId: number;
  name: string;
  sickDays: number;
  total: number;
  /** Sick days it couldn't estimate — the accountant works these out. */
  byHandDays: number;
  awe: number | null;
  weeklySsp: number | null;
  qualifyingDaysPerWeek: number | null;
  notes: string[];
}

/** A person's hourly rate went up or down this period (Planday's own rate
 *  on their shifts). The email puts these in bold for the accountant. */
export interface RateChange {
  plandayEmployeeId: number;
  name: string;
  /** The rate on their shift before the change. */
  previousRate: number;
  newRate: number;
  /** First shift date at the new rate (inside the period). */
  effectiveFrom: string;
}

export interface PayrollData {
  period: { from: string; to: string; label: string };
  people: PayrollPerson[];
  /** Hourly rate changes this period. Absent on older/sample data. */
  rateChanges?: RateChange[];
  sick: SickDay[];
  ssp: SspSummary[];
  joiners: StaffChange[];
  leavers: StaffChange[];
  totals: {
    hours: number; grossPay: number;
    productionHours: number; productionPay: number;
    officeHours: number; officePay: number;
    holidayHours: number; holidayPay: number;
    /** Σ estimated SSP — NOT in grossPay; the accountant confirms it. */
    sspEstimate: number;
  };
  warnings: string[];
}

// ── Input ─────────────────────────────────────────────────────────────────

/** One approved shift from /payroll/v1.0/payroll (PlandayShiftPayroll). */
export interface PayrollShiftInput {
  id: number;
  employeeId: number;
  date: string;
  start: string;
  end: string;
  salary: number;
  breaks?: PlandayPayrollBreak[] | null;
  wage?: { rate?: number | null; type?: string | null } | null;
  positionId?: number | null;
}

/** A Planday HR employee, active or deactivated. Date fields are optional
 *  because Planday leaves them off when unset. */
export interface PayrollEmployeeInput {
  id: number;
  firstName?: string | null;
  lastName?: string | null;
  hiredFrom?: string | null;
  hiredDate?: string | null;
  deactivationDate?: string | null;
  dateTimeDeactivated?: string | null;
  deactivatedDate?: string | null;
  terminationDate?: string | null;
  endDate?: string | null;
}

/** Fields that may carry a deactivated employee's leaving date, in order. */
export const LEAVER_DATE_FIELDS = [
  "deactivationDate", "dateTimeDeactivated", "deactivatedDate", "terminationDate", "endDate",
] as const;

export interface PayrollAbsenceRecordInput {
  id: number;
  employeeId: number;
  status: string;
  registrations?: Array<{
    date?: string | null;
    account?: { id?: number | null; costs?: Array<{ value?: number | null; unit?: { type?: string | null } | null }> | null } | null;
    hours?: number | null;
  }> | null;
}

/** A person's Planday contract rule, as services/planday-employment.ts
 *  reports it. Absent = not asked (e.g. not linked). */
export interface PayrollContractInput {
  plandayEmployeeId: number;
  status: "ok" | "unreachable" | "not_configured";
  rule: string | null;
  ruleDescription?: string | null;
}

export interface PayrollAppUserInput {
  id: number;
  name: string;
  plandayEmployeeId: number | null;
  isActive: boolean;
  /** Latest issued in-app contract's weekly hours text. */
  issuedWeeklyHours: string | null;
  issuedAt: string | null;
  /** Latest uploaded old contract with hours. */
  uploaded: ContractHoursCandidates["uploaded"];
}

export interface PayrollInput {
  period: PayPeriod;
  payrollRows: PayrollShiftInput[];
  /** Active Planday employees. */
  employees: PayrollEmployeeInput[];
  /** Deactivated Planday employees; null when they couldn't be fetched. */
  deactivatedEmployees: PayrollEmployeeInput[] | null;
  absenceRecords: PayrollAbsenceRecordInput[];
  absenceAccounts: Array<{ id: number; name: string }>;
  /** Rota shifts for the period (any status) and Planday's shift types —
   *  sick-typed shifts are sick days too. Optional: absent = absences only. */
  rotaShifts?: ReadonlyArray<{ id: number; employeeId: number | null; date: string; startDateTime?: string | null; endDateTime?: string | null; shiftTypeId?: number | null }>;
  shiftTypes?: ReadonlyArray<{ id: number; name: string }>;
  /** false = don't look for leavers in Planday (the report's leavers are
   *  added by hand — Planday only marks them after their last payroll). */
  listLeavers?: boolean;
  contracts: PayrollContractInput[];
  appUsers: PayrollAppUserInput[];
  /** Planday positions and sections — which shifts are office work.
   *  Optional: absent = everything is production. */
  positions?: ReadonlyArray<{ id: number; name: string; sectionId?: number | null }>;
  sections?: ReadonlyArray<{ id: number; name: string }>;
  /** Before the period, for the SSP estimate: sickness back to `from` (for
   *  linked spells and the 28-week limit) and approved shifts' pay (for
   *  average weekly earnings). Absent = only the period itself is used. */
  history?: {
    from: string;
    payrollRows: PayrollShiftInput[];
    absenceRecords: PayrollAbsenceRecordInput[];
    rotaShifts?: PayrollInput["rotaShifts"];
  };
  /** Approved shifts in the weeks just before the period — the rate a
   *  person was on before, so a rise that starts on the period's first day
   *  is still spotted. Absent = only changes inside the period are found. */
  previousRows?: PayrollShiftInput[];
}

/**
 * Hourly rate changes: for each person and Planday position, their approved
 * hourly shifts in time order (the weeks before the period, then the
 * period); every shift inside the period whose rate differs from that
 * position's previous shift is a change. Keyed by position because Planday
 * rates belong to employee groups, so someone who does production and
 * office work can sit on two rates without anything having changed. One
 * line per person, old rate and new rate (the earliest date the new rate
 * starts). Someone with no earlier shift isn't a change — nothing to compare.
 */
export function findRateChanges(
  periodRows: readonly PayrollShiftInput[],
  previousRows: readonly PayrollShiftInput[],
  period: { from: string; to: string },
  nameOf: (plandayEmployeeId: number) => string,
): RateChange[] {
  const seen = new Set<number>();
  const byKey = new Map<string, PayrollShiftInput[]>();
  for (const r of [...previousRows, ...periodRows]) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    const d = day(r.date);
    if (!d || d > period.to) continue;
    if (wageKind(r.wage?.type) !== "hourly" || typeof r.wage?.rate !== "number") continue;
    const key = `${r.employeeId}:${r.positionId ?? "-"}`;
    const list = byKey.get(key) ?? [];
    list.push(r);
    byKey.set(key, list);
  }
  const out = new Map<string, RateChange>();
  for (const rows of byKey.values()) {
    rows.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1].wage!.rate as number;
      const next = rows[i].wage!.rate as number;
      const d = day(rows[i].date)!;
      if (Math.abs(next - prev) < 0.005 || d < period.from) continue;
      const pd = rows[i].employeeId;
      const k = `${pd}:${prev}:${next}`;
      const had = out.get(k);
      if (!had || d < had.effectiveFrom) {
        out.set(k, { plandayEmployeeId: pd, name: nameOf(pd), previousRate: prev, newRate: next, effectiveFrom: d });
      }
    }
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name) || a.effectiveFrom.localeCompare(b.effectiveFrom));
}

/** Sick dates per Planday employee in [from, to], by the same rules as the
 *  report's sick days (sick-named absence accounts, sick-typed rota shifts;
 *  declined records left out). */
export function sickDatesByEmployee(
  records: readonly PayrollAbsenceRecordInput[],
  accountName: ReadonlyMap<number, string>,
  rotaShifts: PayrollInput["rotaShifts"],
  shiftTypeName: ReadonlyMap<number, string>,
  from: string, to: string,
): Map<number, Set<string>> {
  const out = new Map<number, Set<string>>();
  const add = (id: number, d: string) => { const s = out.get(id) ?? new Set<string>(); s.add(d); out.set(id, s); };
  for (const rec of records) {
    if (rec.status === "Declined") continue;
    for (const reg of rec.registrations ?? []) {
      const d = day(reg.date);
      const acc = reg.account?.id;
      if (d && d >= from && d <= to && acc != null && isSickName(accountName.get(acc))) add(rec.employeeId, d);
    }
  }
  for (const sh of rotaShifts ?? []) {
    const d = day(sh.date);
    if (d && d >= from && d <= to && sh.employeeId != null && sh.shiftTypeId != null && isSickName(shiftTypeName.get(sh.shiftTypeId))) add(sh.employeeId, d);
  }
  return out;
}

/** Days each person was DUE to work: any rota shift (sick, late or worked)
 *  and any absence day that isn't declined (holiday, sickness). SSP's
 *  qualifying days come from these, so a week on holiday still counts as a
 *  normal working week (Graeme, 1 Dec 2026: Kyra works Mon/Tue/Fri, but
 *  holiday in the 8 weeks before made her average 2 days, not 3). */
export function dueDatesByEmployee(
  records: readonly PayrollAbsenceRecordInput[],
  rotaShifts: PayrollInput["rotaShifts"],
  from: string, to: string,
): Map<number, Set<string>> {
  const out = new Map<number, Set<string>>();
  const add = (id: number, d: string) => { const s = out.get(id) ?? new Set<string>(); s.add(d); out.set(id, s); };
  for (const rec of records) {
    if (rec.status === "Declined") continue;
    for (const reg of rec.registrations ?? []) {
      const d = day(reg.date);
      if (d && d >= from && d <= to) add(rec.employeeId, d);
    }
  }
  for (const sh of rotaShifts ?? []) {
    const d = day(sh.date);
    if (d && d >= from && d <= to && sh.employeeId != null) add(sh.employeeId, d);
  }
  return out;
}

// ── Helpers ───────────────────────────────────────────────────────────────

const round2 = (n: number) => Math.round(n * 100) / 100;
const day = (s: string | null | undefined) => (s ? s.slice(0, 10) : null);
const within = (d: string | null, p: PayPeriod) => d != null && d >= p.from && d <= p.to;

/** "5 days", "4 days a week", "3-day week" → that number; else null. */
export function parseContractDays(...texts: Array<string | null | undefined>): number | null {
  for (const t of texts) {
    if (!t) continue;
    const m = /(\d+(?:\.\d+)?)\s*-?\s*days?\b/i.exec(t);
    if (m) {
      const n = Number(m[1]);
      if (n > 0 && n <= 7) return n;
    }
  }
  return null;
}

/** A registration's hours: the Hours cost Planday puts on the account
 *  (what the live data carries), else a bare `hours`. null = no hours. */
export function registrationHours(reg: NonNullable<PayrollAbsenceRecordInput["registrations"]>[number]): number | null {
  const costs = reg.account?.costs ?? [];
  const h = costs.filter(c => /hour/i.test(c.unit?.type ?? "Hours") && typeof c.value === "number");
  if (h.length > 0) return round2(h.reduce((n, c) => n + (c.value as number), 0));
  return typeof reg.hours === "number" ? reg.hours : null;
}

/** Production unless the position sits in a section that isn't Production. */
export function isProductionSection(name: string | null | undefined): boolean {
  return name == null || /production/i.test(name);
}

function wageKind(type: string | null | undefined): "hourly" | "salaried" | "other" {
  const t = type ?? "";
  if (/hour/i.test(t)) return "hourly";
  if (/salary|month/i.test(t)) return "salaried";
  return "other";
}

export function leaverDate(e: PayrollEmployeeInput): string | null {
  for (const f of LEAVER_DATE_FIELDS) {
    const v = day(e[f]);
    if (v) return v;
  }
  return null;
}

// ── Assembly ──────────────────────────────────────────────────────────────

export function assemblePayroll(input: PayrollInput): PayrollData {
  const { period } = input;
  const warnings: string[] = [];

  // Planday id → app user (an active one wins over a deactivated duplicate).
  const userByPd = new Map<number, PayrollAppUserInput>();
  for (const u of input.appUsers) {
    if (u.plandayEmployeeId == null) continue;
    const prev = userByPd.get(u.plandayEmployeeId);
    if (prev) {
      warnings.push(`${prev.name} and ${u.name} are both linked to Planday employee ${u.plandayEmployeeId}.`);
      if (prev.isActive || !u.isActive) continue;
    }
    userByPd.set(u.plandayEmployeeId, u);
  }

  const employeeById = new Map<number, PayrollEmployeeInput>();
  for (const e of input.deactivatedEmployees ?? []) employeeById.set(e.id, e);
  for (const e of input.employees) employeeById.set(e.id, e); // active wins

  const nameOf = (pdId: number): string => {
    const e = employeeById.get(pdId);
    const n = e ? `${e.firstName ?? ""} ${e.lastName ?? ""}`.trim() : "";
    return n || userByPd.get(pdId)?.name || `Planday employee ${pdId}`;
  };

  const contractById = new Map(input.contracts.map(c => [c.plandayEmployeeId, c]));
  let unreachableRules = 0;
  const contractFor = (pdId: number) => {
    const u = userByPd.get(pdId);
    const c = contractById.get(pdId);
    if (c?.status === "unreachable") unreachableRules++;
    const chosen = chooseContractedHours({
      issued: u?.issuedWeeklyHours != null ? { weeklyHours: u.issuedWeeklyHours, issuedAt: u.issuedAt } : null,
      planday: !c ? { rule: null, status: "not_linked" } : { rule: c.status === "ok" ? c.rule : null, status: c.status },
      uploaded: u?.uploaded ?? null,
    });
    const days = c?.status === "ok" ? parseContractDays(c.rule, c.ruleDescription) : null;
    return { hours: chosen.hours, days };
  };
  const contractCache = new Map<number, { hours: number | null; days: number | null }>();
  const contractOf = (pdId: number) => {
    let c = contractCache.get(pdId);
    if (!c) { c = contractFor(pdId); contractCache.set(pdId, c); }
    return c;
  };

  // ── People: approved shifts in the period ──
  const seenShift = new Set<number>();
  const rowsByEmployee = new Map<number, PayrollShiftInput[]>();
  let outside = 0;
  for (const r of input.payrollRows) {
    if (seenShift.has(r.id)) continue;
    seenShift.add(r.id);
    if (!within(day(r.date), period)) { outside++; continue; }
    const list = rowsByEmployee.get(r.employeeId) ?? [];
    list.push(r);
    rowsByEmployee.set(r.employeeId, list);
  }
  if (outside > 0) warnings.push(`${outside} shift${outside === 1 ? "" : "s"} dated outside ${period.label} left out.`);

  // ── Holiday: approved registrations on holiday accrual accounts ──
  const accountName = new Map(input.absenceAccounts.map(a => [a.id, a.name]));
  const holidayByEmployee = new Map<number, number>();
  const pendingHoliday = new Set<number>();
  let holidayNoHours = 0;
  for (const rec of input.absenceRecords) {
    if (rec.status === "Declined") continue;
    for (const reg of rec.registrations ?? []) {
      const date = day(reg.date);
      if (!within(date, period)) continue;
      const accId = reg.account?.id;
      const accName = accId != null ? accountName.get(accId) : undefined;
      if (accName === undefined || isAbsenceReasonName(accName)) continue;
      if (rec.status !== "Approved") { pendingHoliday.add(rec.id); continue; }
      const h = registrationHours(reg);
      if (h == null) { holidayNoHours++; continue; }
      holidayByEmployee.set(rec.employeeId, round2((holidayByEmployee.get(rec.employeeId) ?? 0) + h));
    }
  }
  if (pendingHoliday.size > 0) {
    warnings.push(`${pendingHoliday.size} holiday request${pendingHoliday.size === 1 ? " is" : "s are"} not approved in Planday yet, so ${pendingHoliday.size === 1 ? "isn't" : "aren't"} paid here.`);
  }
  if (holidayNoHours > 0) warnings.push(`${holidayNoHours} holiday day${holidayNoHours === 1 ? " has" : "s have"} no hours in Planday — not paid here; check by hand.`);

  // ── Office work: which positions sit outside the Production section ──
  const sectionName = new Map((input.sections ?? []).map(x => [x.id, x.name]));
  const positionById = new Map((input.positions ?? []).map(x => [x.id, x]));
  const unsectioned = new Set<string>();
  const officeWorkOf = (r: PayrollShiftInput): string | null => {
    if (r.positionId == null) return null;
    const pos = positionById.get(r.positionId);
    if (!pos) return null;
    const sec = pos.sectionId != null ? sectionName.get(pos.sectionId) : undefined;
    if (sec === undefined) { if (input.sections) unsectioned.add(pos.name); return null; }
    return isProductionSection(sec) ? null : pos.name;
  };

  const people: PayrollPerson[] = [];
  let totalHours = 0;
  let totalPay = 0;
  const tot = { productionHours: 0, productionPay: 0, officeHours: 0, officePay: 0, holidayHours: 0, holidayPay: 0 };
  const everyone = new Set<number>([...rowsByEmployee.keys(), ...holidayByEmployee.keys()]);
  for (const pdId of everyone) {
    const rows = rowsByEmployee.get(pdId) ?? [];
    const name = nameOf(pdId);
    const t = payrollTotals(rows.map(r => ({ ...r, breaks: r.breaks ?? [] })));

    // Split the shifts: production above the line, office work below.
    const office = new Map<string, { hours: number; pay: number }>();
    let officeHours = 0;
    let officePay = 0;
    for (const r of rows) {
      const work = officeWorkOf(r);
      if (!work) continue;
      const one = payrollTotals([{ ...r, breaks: r.breaks ?? [] }]);
      const o = office.get(work) ?? { hours: 0, pay: 0 };
      o.hours += one.totalHours;
      o.pay += one.grossWages;
      office.set(work, o);
      officeHours += one.totalHours;
      officePay += one.grossWages;
    }

    const sorted = [...rows].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    const hourly = sorted.filter(r => wageKind(r.wage?.type) === "hourly");
    const salaried = sorted.some(r => wageKind(r.wage?.type) === "salaried");
    const other = sorted.filter(r => wageKind(r.wage?.type) === "other");
    const rates = [...new Set(hourly.map(r => r.wage?.rate).filter((n): n is number => typeof n === "number"))];
    const hoursByRate = rates.sort((a, b) => a - b).map(rate => {
      const at = payrollTotals(hourly.filter(r => r.wage?.rate === rate).map(r => ({ ...r, breaks: r.breaks ?? [] })));
      return { rate, hours: round2(at.totalHours), pay: round2(at.grossWages) };
    });
    const hourlyRate = hourly.length ? (hourly[hourly.length - 1].wage?.rate ?? null) : null;
    if (rates.length > 1) {
      warnings.push(`${name}'s hourly rate changed during the period (${rates.map(r => `£${r.toFixed(2)}`).join(", ")}); the latest is shown.`);
    }
    if (other.length > 0) {
      warnings.push(`${name} has ${other.length} shift${other.length === 1 ? "" : "s"} with an unrecognised wage type ("${other[0].wage?.type ?? "none"}").`);
    }
    if (salaried) {
      warnings.push(`${name} is salaried in Planday — check their pay against their salary, not their shifts.`);
    }
    if (!userByPd.has(pdId)) warnings.push(`${name} (Planday ${pdId}) isn't linked to anyone in the app.`);

    const holidayHours = holidayByEmployee.get(pdId) ?? 0;
    const holidayPay = holidayHours > 0 && hourlyRate != null ? round2(holidayHours * hourlyRate) : holidayHours > 0 ? null : 0;
    if (holidayHours > 0 && holidayPay == null) {
      warnings.push(`${name} has ${round2(holidayHours)} hours of holiday but no hourly shift this period to take a rate from — work out their holiday pay by hand.`);
    }

    const productionHours = t.totalHours - officeHours;
    const productionPay = t.grossWages - officePay;
    const hours = t.totalHours + holidayHours;
    const gross = t.grossWages + (holidayPay ?? 0);
    totalHours += hours;
    totalPay += gross;
    tot.productionHours += productionHours;
    tot.productionPay += productionPay;
    tot.officeHours += officeHours;
    tot.officePay += officePay;
    tot.holidayHours += holidayHours;
    tot.holidayPay += holidayPay ?? 0;

    const c = contractOf(pdId);
    people.push({
      plandayEmployeeId: pdId,
      appUserId: userByPd.get(pdId)?.id ?? null,
      name,
      hours: round2(hours),
      shifts: rows.length,
      hourlyRate,
      salaried,
      grossPay: round2(gross),
      productionHours: round2(productionHours),
      productionPay: round2(productionPay),
      officeHours: round2(officeHours),
      officePay: round2(officePay),
      hoursByRate,
      office: [...office.entries()].map(([work, o]) => ({ work, hours: round2(o.hours), pay: round2(o.pay) })).sort((a, b) => a.work.localeCompare(b.work)),
      holidayHours: round2(holidayHours),
      holidayPay,
      contractHoursPerWeek: c.hours,
      contractDaysPerWeek: c.days,
    });
  }
  if (unsectioned.size > 0) {
    warnings.push(`Planday position${unsectioned.size === 1 ? "" : "s"} ${[...unsectioned].sort().join(", ")} ${unsectioned.size === 1 ? "isn't" : "aren't"} in a section, so ${unsectioned.size === 1 ? "it's" : "they're"} counted as production — put ${unsectioned.size === 1 ? "it" : "them"} in the right section in Planday.`);
  }
  people.sort((a, b) => a.name.localeCompare(b.name));

  // No warning for linked people with no approved shifts (Graeme, 1 Dec 2026):
  // it only ever named the admin login and the two directors, who are on
  // salary — noise every month. Unapproved holiday still warns below.

  // ── Sickness ──
  const sickKey = new Map<string, SickDay>();
  const pendingSick = new Set<number>();
  const unknownAccounts = new Set<number>();
  for (const rec of input.absenceRecords) {
    if (rec.status === "Declined") continue;
    for (const reg of rec.registrations ?? []) {
      const date = day(reg.date);
      if (!within(date, period)) continue;
      const accId = reg.account?.id;
      const accName = accId != null ? accountName.get(accId) : undefined;
      if (accId != null && accName === undefined) { unknownAccounts.add(accId); continue; }
      if (!isSickName(accName)) continue;
      if (rec.status !== "Approved") pendingSick.add(rec.id);
      const key = `${rec.employeeId}|${date}`;
      const existing = sickKey.get(key);
      const hours = registrationHours(reg);
      if (existing) {
        if (hours != null) existing.hours = round2((existing.hours ?? 0) + hours);
        continue;
      }
      const c = contractOf(rec.employeeId);
      sickKey.set(key, {
        plandayEmployeeId: rec.employeeId,
        name: nameOf(rec.employeeId),
        date: date!,
        hours,
        ssp: null,
        contractHoursPerWeek: c.hours,
        contractDaysPerWeek: c.days,
      });
    }
  }
  const shiftTypeName = new Map((input.shiftTypes ?? []).map(t => [t.id, t.name]));
  for (const s of input.rotaShifts ?? []) {
    const date = day(s.date);
    if (s.employeeId == null || s.shiftTypeId == null || !within(date, period)) continue;
    if (!isSickName(shiftTypeName.get(s.shiftTypeId))) continue;
    const key = `${s.employeeId}|${date}`;
    if (sickKey.has(key)) continue;
    const ms = s.startDateTime && s.endDateTime ? Date.parse(s.endDateTime) - Date.parse(s.startDateTime) : NaN;
    const c = contractOf(s.employeeId);
    sickKey.set(key, {
      plandayEmployeeId: s.employeeId,
      name: nameOf(s.employeeId),
      date: date!,
      hours: Number.isFinite(ms) && ms > 0 ? round2(ms / 3_600_000) : null,
      ssp: null,
      contractHoursPerWeek: c.hours,
      contractDaysPerWeek: c.days,
    });
  }
  const sick = [...sickKey.values()].sort((a, b) => a.name.localeCompare(b.name) || a.date.localeCompare(b.date));
  if (pendingSick.size > 0) {
    warnings.push(`${pendingSick.size} sickness record${pendingSick.size === 1 ? " is" : "s are"} not approved in Planday yet but are included.`);
  }
  if (unknownAccounts.size > 0) {
    warnings.push(`Absence records use account${unknownAccounts.size === 1 ? "" : "s"} ${[...unknownAccounts].join(", ")} that Planday didn't list — not counted.`);
  }

  // ── Statutory Sick Pay: an estimate per person (ssp.ts) ──
  const ssp: SspSummary[] = [];
  const h = input.history;
  const lookbackFrom = h?.from ?? period.from;
  const earlierSick = h
    ? sickDatesByEmployee(h.absenceRecords, accountName, h.rotaShifts, shiftTypeName, h.from, addDaysIso(period.from, -1))
    : new Map<number, Set<string>>();
  const payRows = new Map<number, PayrollShiftInput>();
  for (const r of [...(h?.payrollRows ?? []), ...input.payrollRows]) payRows.set(r.id, r);
  const dueDates = dueDatesByEmployee(
    [...(h?.absenceRecords ?? []), ...input.absenceRecords],
    [...(h?.rotaShifts ?? []), ...(input.rotaShifts ?? [])],
    lookbackFrom, period.to,
  );
  const sickByEmployee = new Map<number, SickDay[]>();
  for (const sd of sick) sickByEmployee.set(sd.plandayEmployeeId, [...(sickByEmployee.get(sd.plandayEmployeeId) ?? []), sd]);
  for (const [pdId, sds] of sickByEmployee) {
    const pay = [...payRows.values()]
      .filter(r => r.employeeId === pdId)
      .map(r => ({ date: day(r.date)!, pay: payrollTotals([{ ...r, breaks: r.breaks ?? [] }]).grossWages }));
    const e = estimateSsp({
      sickDates: sds.map(x => x.date),
      earlierSickDates: [...(earlierSick.get(pdId) ?? [])],
      lookbackFrom,
      pay,
      dueDates: [...(dueDates.get(pdId) ?? [])],
      contractDaysPerWeek: contractOf(pdId).days,
    });
    const byDate = new Map(e.days.map(x => [x.date, x.amount]));
    for (const sd of sds) sd.ssp = byDate.get(sd.date) ?? null;
    ssp.push({
      plandayEmployeeId: pdId, name: sds[0].name, sickDays: sds.length, total: e.total,
      byHandDays: e.days.filter(x => x.amount == null).length,
      awe: e.awe, weeklySsp: e.weeklySsp, qualifyingDaysPerWeek: e.qualifyingDaysPerWeek, notes: e.notes,
    });
  }
  ssp.sort((a, b) => a.name.localeCompare(b.name));

  // ── Joiners and leavers ──
  const change = (e: PayrollEmployeeInput, date: string): StaffChange => ({
    plandayEmployeeId: e.id, appUserId: userByPd.get(e.id)?.id ?? null, name: nameOf(e.id), date,
  });
  const joiners: StaffChange[] = [];
  let withHireDate = 0;
  for (const e of employeeById.values()) {
    const hired = day(e.hiredFrom) ?? day(e.hiredDate);
    if (hired) withHireDate++;
    if (within(hired, period)) joiners.push(change(e, hired!));
  }
  if (employeeById.size > 0 && withHireDate === 0) {
    warnings.push("Planday gave no hire dates, so joiners can't be listed.");
  }

  const leavers: StaffChange[] = [];
  if (input.listLeavers === false) {
    // Leavers come from the hand-added list instead.
  } else if (input.deactivatedEmployees == null) {
    warnings.push("Couldn't fetch deactivated employees from Planday, so leavers can't be listed.");
  } else {
    const undated: string[] = [];
    for (const e of input.deactivatedEmployees) {
      const left = leaverDate(e);
      if (!left) { undated.push(nameOf(e.id)); continue; }
      if (within(left, period)) leavers.push(change(e, left));
    }
    if (undated.length > 0) {
      warnings.push(`Planday gave no leaving date for ${undated.length} deactivated employee${undated.length === 1 ? "" : "s"} (${undated.slice(0, 5).join(", ")}${undated.length > 5 ? ", …" : ""}) — check leavers by hand.`);
    }
  }
  const byDate = (a: StaffChange, b: StaffChange) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name);
  joiners.sort(byDate);
  leavers.sort(byDate);

  if (unreachableRules > 0) warnings.push("Couldn't reach Planday for some contract rules — contracted hours may be missing.");

  const rateChanges = findRateChanges(input.payrollRows, input.previousRows ?? [], period, nameOf);

  return {
    period: { from: period.from, to: period.to, label: period.label },
    people,
    rateChanges,
    sick,
    ssp,
    joiners,
    leavers,
    totals: {
      hours: round2(totalHours), grossPay: round2(totalPay),
      productionHours: round2(tot.productionHours), productionPay: round2(tot.productionPay),
      officeHours: round2(tot.officeHours), officePay: round2(tot.officePay),
      holidayHours: round2(tot.holidayHours), holidayPay: round2(tot.holidayPay),
      sspEstimate: round2(ssp.reduce((n, x) => n + x.total, 0)),
    },
    warnings,
  };
}
