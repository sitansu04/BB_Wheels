import { HttpError } from '../../middleware/errors.ts';
import { errorCode } from '../../models/query.ts';

/** The freight database functions fail with these codes. */
export function freightError(error: unknown) {
  switch (errorCode(error)) {
    case 'BB404': return new HttpError(404, 'Load not found.', 'not_found');
    case 'BB403': return new HttpError(403, 'You cannot book your own load.', 'own_load');
    case 'BB409': return new HttpError(409, 'That many tonnes are no longer available. Check the balance and try again.', 'not_enough_left');
    case 'BB410': return new HttpError(409, 'Add your maximum capacity before booking.', 'capacity_missing');
    case 'BB411': return new HttpError(409, 'This is more than your free capacity. Deliver a trip or update your maximum capacity.', 'over_capacity');
    case 'BB412': return new HttpError(409, 'The load owner has just changed this load. Check the new details and try again.', 'load_changed');
    case 'BB414': return new HttpError(409, 'The ready date of this load has passed, so it is closed.', 'load_expired');
    case 'BB415': return new HttpError(409, 'This is less than the smallest booking for this load.', 'below_minimum');
    default: return error;
  }
}
