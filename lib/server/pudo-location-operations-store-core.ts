const CAPABILITIES = [
  "walk_in_intake",
  "parcel_measurement",
  "custody_acceptance",
  "payment_collection",
  "parcel_handover",
  "parcel_release",
] as const;
type Capability = typeof CAPABILITIES[number];
export type AvailabilityStatus = "available" | "unavailable";
export type CapacityBasis = "at_a_time" | "per_hour" | "per_day";
export type Interval = { start: string; end: string };
export type WeeklyDay = { dayOfWeek: number; intervals: Interval[] };
export type AvailabilityException = { date: string; status: "closed" | "hours"; intervals: Interval[] };
export type Availability = {
  timezone: string;
  status: AvailabilityStatus;
  statusReason: string;
  weeklySchedule: WeeklyDay[];
  exceptions: AvailabilityException[];
};
export type CapacityLimit = { capabilityId: Capability; maximum: number; unit: string; basis: CapacityBasis };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function validateTime(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new TypeError(`${label} must use 24-hour HH:mm format.`);
  }
  return value;
}
function validateIntervals(value: unknown, label: string): Interval[] {
  if (!Array.isArray(value) || value.length > 8) {
    throw new TypeError(`${label} must contain no more than eight opening intervals.`);
  }
  const intervals = value.map((item, index) => {
    if (!isRecord(item)) throw new TypeError(`${label} contains an invalid interval.`);
    const start = validateTime(item.start, `${label} interval ${index + 1} start`);
    const end = validateTime(item.end, `${label} interval ${index + 1} end`);
    if (start >= end) throw new TypeError(`${label} intervals must end after they start and cannot cross midnight.`);
    return { start, end };
  }).sort((a, b) => a.start.localeCompare(b.start));
  for (let index = 1; index < intervals.length; index++) {
    if (intervals[index - 1].end > intervals[index].start) {
      throw new TypeError(`${label} contains overlapping opening intervals.`);
    }
  }
  return intervals;
}
export function validateAvailability(value: unknown): Availability {
  if (!isRecord(value)) throw new TypeError("A valid availability schedule is required.");
  const timezone = value.timezone;
  if (typeof timezone !== "string" || !timezone.trim() || timezone.length > 80) {
    throw new TypeError("Select a valid IANA time zone for this PUDO location.");
  }
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }).format(); }
  catch { throw new TypeError("The availability time zone is not recognised."); }
  if (value.status !== "available" && value.status !== "unavailable") {
    throw new TypeError("Availability status must be available or unavailable.");
  }
  const statusReason = typeof value.statusReason === "string" ? value.statusReason.trim() : "";
  if (statusReason.length > 500) throw new TypeError("Availability status reason cannot exceed 500 characters.");
  if (value.status === "unavailable" && !statusReason) {
    throw new TypeError("A reason is required when the PUDO location is marked unavailable.");
  }
  if (!Array.isArray(value.weeklySchedule) || value.weeklySchedule.length !== 7) {
    throw new TypeError("Provide one weekly schedule entry for every day of the week.");
  }
  const days = value.weeklySchedule.map((item) => {
    if (!isRecord(item) || !Number.isInteger(item.dayOfWeek) ||
      Number(item.dayOfWeek) < 0 || Number(item.dayOfWeek) > 6) {
      throw new TypeError("Weekly schedule days must use weekday numbers from 0 (Sunday) to 6 (Saturday).");
    }
    return {
      dayOfWeek: Number(item.dayOfWeek),
      intervals: validateIntervals(item.intervals, `Day ${item.dayOfWeek}`),
    };
  }).sort((a, b) => a.dayOfWeek - b.dayOfWeek);
  if (new Set(days.map((day) => day.dayOfWeek)).size !== 7) {
    throw new TypeError("Each weekday must appear exactly once in the weekly schedule.");
  }
  if (!Array.isArray(value.exceptions) || value.exceptions.length > 100) {
    throw new TypeError("Availability exceptions must be a list of no more than 100 dates.");
  }
  const exceptions = value.exceptions.map((item) => {
    if (!isRecord(item) || typeof item.date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(item.date) ||
      !Number.isFinite(new Date(`${item.date}T00:00:00.000Z`).getTime()) ||
      new Date(`${item.date}T00:00:00.000Z`).toISOString().slice(0, 10) !== item.date) {
      throw new TypeError("Each availability exception must have a real calendar date in YYYY-MM-DD format.");
    }
    if (item.status !== "closed" && item.status !== "hours") {
      throw new TypeError("An availability exception must be closed or provide replacement hours.");
    }
    const intervals = validateIntervals(item.intervals, `Exception ${item.date}`);
    if (item.status === "closed" && intervals.length !== 0) {
      throw new TypeError("A closed-date exception cannot contain opening intervals.");
    }
    if (item.status === "hours" && intervals.length === 0) {
      throw new TypeError("A replacement-hours exception must contain at least one opening interval.");
    }
    const status: AvailabilityException["status"] = item.status;
    return { date: item.date, status, intervals };
  }).sort((a, b) => a.date.localeCompare(b.date));
  if (new Set(exceptions.map((item) => item.date)).size !== exceptions.length) {
    throw new TypeError("An availability date can have only one exception.");
  }
  if (value.status === "available" &&
    days.every((day) => day.intervals.length === 0) &&
    exceptions.every((item) => item.status !== "hours")) {
    throw new TypeError("An available PUDO location must have at least one opening interval in its weekly schedule or date exceptions.");
  }
  return {
    timezone: timezone.trim(),
    status: value.status,
    statusReason,
    weeklySchedule: days,
    exceptions,
  };
}
export function validateCapacity(value: unknown, capabilities: unknown): CapacityLimit[] {
  if (!Array.isArray(value) || value.length > CAPABILITIES.length) {
    throw new TypeError("Capacity limits must be a list of supported PUDO activities.");
  }
  const enabled = new Set(Array.isArray(capabilities) ? capabilities : []);
  const limits = value.map((item) => {
    if (!isRecord(item) || typeof item.capabilityId !== "string" ||
      !CAPABILITIES.includes(item.capabilityId as Capability) ||
      !enabled.has(item.capabilityId)) {
      throw new TypeError("Capacity can only be configured for a currently approved PUDO capability.");
    }
    const maximum = item.maximum;
    if (typeof maximum !== "number" || !Number.isFinite(maximum) || maximum <= 0 || maximum > 1_000_000_000) {
      throw new TypeError("Each capacity maximum must be a positive number no greater than 1,000,000,000.");
    }
    if (typeof item.unit !== "string" || !item.unit.trim() || item.unit.length > 40) {
      throw new TypeError("Enter the actual unit used to measure this capacity (maximum 40 characters).");
    }
    if (!["at_a_time", "per_hour", "per_day"].includes(String(item.basis))) {
      throw new TypeError("Capacity basis must be at a time, per hour or per day.");
    }
    return {
      capabilityId: item.capabilityId as Capability,
      maximum,
      unit: item.unit.trim(),
      basis: item.basis as CapacityBasis,
    };
  }).sort((a, b) => a.capabilityId.localeCompare(b.capabilityId));
  if (new Set(limits.map((item) => item.capabilityId)).size !== limits.length) {
    throw new TypeError("Each PUDO capability can have only one capacity limit.");
  }
  return limits;
}

export function assertLocationId(id: string) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    throw new TypeError("A valid PUDO location ID is required.");
  }
}
export function requiredReason(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 1000) {
    throw new TypeError("A reason for the operational configuration change is required (maximum 1000 characters).");
  }
  return value.trim();
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function validateTime(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new TypeError(`${label} must use 24-hour HH:mm format.`);
  }
  return value;
}
function validateIntervals(value: unknown, label: string): Interval[] {
  if (!Array.isArray(value) || value.length > 8) {
    throw new TypeError(`${label} must contain no more than eight opening intervals.`);
  }
  const intervals = value.map((item, index) => {
    if (!isRecord(item)) throw new TypeError(`${label} contains an invalid interval.`);
    const start = validateTime(item.start, `${label} interval ${index + 1} start`);
    const end = validateTime(item.end, `${label} interval ${index + 1} end`);
    if (start >= end) throw new TypeError(`${label} intervals must end after they start and cannot cross midnight.`);
    return { start, end };
  }).sort((a, b) => a.start.localeCompare(b.start));
  for (let index = 1; index < intervals.length; index++) {
    if (intervals[index - 1].end > intervals[index].start) {
      throw new TypeError(`${label} contains overlapping opening intervals.`);
    }
  }
  return intervals;
}

export function resolveCurrentAvailability(availability: unknown, now = new Date()):
  "not_configured" | "temporarily_unavailable" | "open_now" | "closed_now" {
  if (!isRecord(availability)) return "not_configured";
  if (availability.status === "unavailable") return "temporarily_unavailable";
  if (availability.status !== "available" ||
    typeof availability.timezone !== "string" || !Array.isArray(availability.weeklySchedule)) {
    return "not_configured";
  }

  let parts: Record<string, string> = {};
  try {
    parts = Object.fromEntries(new Intl.DateTimeFormat("en", {
      timeZone: availability.timezone,
      year: "numeric", month: "2-digit", day: "2-digit",
      weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(now).map((part) => [part.type, part.value]));
  } catch {
    return "not_configured";
  }

  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday);
  const minuteOfDay = Number(parts.hour) * 60 + Number(parts.minute);
  if (weekday < 0 || !Number.isFinite(minuteOfDay)) return "not_configured";

  const exceptions = availability.exceptions;
  const exception = Array.isArray(exceptions)
    ? exceptions.find((item) => isRecord(item) && item.date === date)
    : undefined;
  let intervals: unknown;
  if (exception && isRecord(exception)) {
    if (exception.status === "closed") return "closed_now";
    intervals = exception.status === "hours" ? exception.intervals : undefined;
  } else {
    const day = availability.weeklySchedule.find((item) =>
      isRecord(item) && item.dayOfWeek === weekday);
    intervals = isRecord(day) ? day.intervals : undefined;
  }

  if (!Array.isArray(intervals) || intervals.length === 0) return "closed_now";
  const open = intervals.some((item) => {
    if (!isRecord(item) || typeof item.start !== "string" || typeof item.end !== "string") return false;
    const start = Number(item.start.slice(0, 2)) * 60 + Number(item.start.slice(3, 5));
    const end = Number(item.end.slice(0, 2)) * 60 + Number(item.end.slice(3, 5));
    return Number.isFinite(start) && Number.isFinite(end) && minuteOfDay >= start && minuteOfDay < end;
  });
  return open ? "open_now" : "closed_now";
}

