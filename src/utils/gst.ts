// GSTIN and PAN checks that need no outside service. They catch typos and
// made-up numbers. They do NOT prove that a business exists or that the person
// registering represents it: an administrator confirms that before approval.

const STATE_BY_CODE: Record<string, string> = {
  '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh',
  '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan',
  '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh',
  '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura',
  '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand',
  '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat',
  '26': 'Dadra & Nagar Haveli and Daman & Diu', '27': 'Maharashtra', '29': 'Karnataka',
  '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu',
  '34': 'Puducherry', '35': 'Andaman & Nicobar Islands', '36': 'Telangana',
  '37': 'Andhra Pradesh', '38': 'Ladakh',
};

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function gstinCheckDigit(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = ALPHABET.indexOf(first14[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return ALPHABET[(36 - (sum % 36)) % 36]!;
}

/** Checks a GSTIN by itself and reads the PAN and state that are built into it. */
export function readGstin(gstin: string): { problem: string } | { problem: null; pan: string; state: string } {
  if (!GSTIN_PATTERN.test(gstin)) return { problem: 'GSTIN must be 15 characters and look like 19AAACE1234F1Z5.' };
  if (gstinCheckDigit(gstin) !== gstin[14]) return { problem: 'This GSTIN is not valid. Please check it for typing mistakes.' };
  const state = STATE_BY_CODE[gstin.slice(0, 2)];
  if (!state) return { problem: 'The first two digits of the GSTIN are not a valid state code.' };
  return { problem: null, pan: gstin.slice(2, 12), state };
}

/** Returns a message explaining the first problem found, or null if all checks pass. */
export function findTaxIdProblem(input: { gstin: string; pan: string; state: string }): string | null {
  const { gstin, pan, state } = input;
  if (!PAN_PATTERN.test(pan)) return 'PAN must look like AAACE1234F.';
  const read = readGstin(gstin);
  if (read.problem !== null) return read.problem;
  if (read.pan !== pan) return 'The PAN does not match the PAN inside the GSTIN.';
  if (read.state !== state) return `This GSTIN is registered in ${read.state}, but you selected ${state}.`;
  return null;
}
