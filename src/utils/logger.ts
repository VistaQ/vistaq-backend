import { currentCorrelationId } from '@src/utils/correlation';

type LogValue = string | number | string[] | undefined;

const MAX_MESSAGE_LENGTH = 300;
const MAX_STACK_FRAMES = 5;

const REDACTIONS: [RegExp, string][] = [
  [/\bBearer\s+\S+/gi, 'Bearer [token]'],
  [/[A-Za-z0-9_+=.-]{40,}(?:\/[A-Za-z0-9_+=/.-]*)?/g, '[token]'],
  [/[^\s"'<>@/=:,;()[\]]+@[^\s"'<>@/=:,;()[\]]+/g, '[email]'],
  // Phone numbers with spaces or dashes, then any run of digits long enough to
  // be a phone number or a sign-in code. Ids made of letters and digits stay.
  [/(?<![\w-])(?:\+|0)\d{1,3}[\s-]\d[\d\s-]{5,}\d(?![\w-])/g, '[number]'],
  [/(?<![\w-])\+?\d{6,}(?![\w-])/g, '[number]'],
];

export function redact(text: string): string {
  return REDACTIONS.reduce(
    (result, [pattern, label]) => result.replace(pattern, label),
    text,
  );
}

function safe(value: LogValue): LogValue {
  if (typeof value === 'string') return redact(value);
  return Array.isArray(value) ? value.map(redact) : value;
}

// The chain from the outer layer to the root cause, one line each.
function describe(error: unknown): { chain: string[]; stack: string[] } {
  const chain: string[] = [];
  let root: unknown = error;
  for (
    let current = error;
    current !== undefined && current !== null && chain.length < 10;
    current = (current as { cause?: unknown }).cause
  ) {
    root = current;
    if (!(current instanceof Error)) {
      chain.push(typeof current);
      break;
    }
    // A JSON error quotes the text it failed on, which can be a request body.
    const message =
      current instanceof SyntaxError ? '' : redact(current.message);
    chain.push(`${current.name}: ${message.slice(0, MAX_MESSAGE_LENGTH)}`);
  }
  const frames =
    root instanceof Error
      ? (root.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line))
      : [];
  return {
    chain,
    stack: frames.slice(0, MAX_STACK_FRAMES).map((line) => line.trim()),
  };
}

function write(
  level: 'error' | 'warn' | 'info',
  event: string,
  fields: Record<string, LogValue>,
  extra: object = {},
): void {
  const entry = {
    level,
    event,
    correlationId: currentCorrelationId(),
    ...Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [key, safe(value)]),
    ),
    ...extra,
  };
  // console.* puts a prefix before the JSON on Lambda, and CloudWatch then
  // cannot search it by field.
  process.stdout.write(`${JSON.stringify(entry)}\n`);
}

export function logError(
  event: string,
  error: unknown,
  fields: Record<string, LogValue> = {},
): void {
  const { chain, stack } = describe(error);
  write('error', event, fields, { error: chain, stack });
}

export function logWarning(
  event: string,
  fields: Record<string, LogValue> = {},
): void {
  write('warn', event, fields);
}

export function logInfo(
  event: string,
  fields: Record<string, LogValue> = {},
): void {
  write('info', event, fields);
}
