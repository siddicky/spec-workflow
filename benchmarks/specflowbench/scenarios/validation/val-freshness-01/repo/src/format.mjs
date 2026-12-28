export function money(cents, currency) {
  const sign = cents < 0 ? "-" : "";
  const digits = String(Math.abs(cents)).padStart(3, "0");
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, ",");
  return `${sign}${whole}.${digits.slice(-2)} ${currency}`;
}

const minute = (ms) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");

export function printStatement(s) {
  const width = Math.max(12, ...s.lines.map((line) => line.label.length)) + 2;
  const rows = s.lines.map((line) => `${line.label.padEnd(width)}${money(line.cents, s.currency).padStart(18)}`);
  return [
    ...rows,
    `${"Total".padEnd(width)}${money(s.totalCents, s.currency).padStart(18)}`,
    `Rates as of ${minute(s.asOf)} UTC`,
  ].join("\n");
}
