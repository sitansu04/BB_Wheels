import type { Row } from '../../models/query.ts';

const pick = (row: Row, keys: string[]) => Object.fromEntries(keys.map((k) => [k, row[k]]));
/** A bank account as its owner sees it. The name the bank reported is left out, because it can be someone else's. */
export const accountView = (a: Row) => pick(a, ['id', 'last4', 'ifsc', 'bank_name', 'status', 'note', 'proof_name', 'is_primary']);
/** For the administrator, who compares the full number and the name with the uploaded proof. */
export const reviewAccountView = (a: Row, owner_name: string) => ({ ...pick(a, ['id', 'holder', 'account_number', 'ifsc', 'bank_name', 'name_at_bank', 'proof_name', 'created_at']), owner_name });
