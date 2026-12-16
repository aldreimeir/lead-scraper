// The warning on Admin and Settings → Booking once the booking page has taken its most bookings for a day.
// Each booking makes Google email an invitation from your calendar, so past the limit the page stops for a while.
import { Callout } from './ui.jsx';
import { fmtWhen } from '../format.js';

export default function BookingLimitNote({ limit, className, action }) {
  if (!limit?.full) return null;
  return (
    <Callout tone="warn" title="The booking page has stopped taking bookings for now" className={className} action={action}>
      {limit.last_day} calls were booked in the last 24 hours, the most it takes in a day. That’s far more than usual, so look through
      the latest calls for fake ones and cancel any you don’t recognise. It takes bookings again
      {limit.reopens_at ? ` from ${fmtWhen(limit.reopens_at)}` : ' within a day'}. Until then, visitors are asked to email hello@humanstudios.co.
    </Callout>
  );
}
