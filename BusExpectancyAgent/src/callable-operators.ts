/*
 * Operators we are allowed to phone directly (operator calls).
 * Any other operator flagged for an operator call (losing fleet, lost operator, ...)
 * gets NO operator call: its buses go to driver calls instead, with the reason
 * "Operator fleet loss, but we have to do driver call, as operator call not allowed".
 *
 * To add one: copy its key from out/dataset.json -> "operators" (left side), e.g.
 *   ksm: 'KSM TRAVELS',
 * The script prints a warning if a key here doesn't match any operator in the data.
 */
export const CALLABLE_OPERATORS: Record<string, string> = {
  gotour: 'Go tour & travels',
  rajeshtransport: 'RAJESH TRANSPORT',
  moksha: 'MOKSHA',
  vrcr: 'VRCR TRAVELS',
  vikram: 'Vikram',
  svbt: 'Svbt',
  gudikati: 'Gudikati',
  intrcitysmartbus: 'IntrCity SmartBus', // "Intercity" and "Intrcity" are the same operator
  vsr: 'VSR',
  kvr: 'KVR',
  sevenhills: 'Seven Hills',
  vandana: 'VANDANA',
  ziel: 'Ziel',
  geepee: 'GEEPEE',
  sriskanda: 'Sri skanda',
  tvk: 'TVK TRAVELS',
  ira: 'IRA',
  flixbus: 'FLIX BUS',
  ksrtc: 'KSRTC',
};

export const NOT_ALLOWED_WHY = 'Operator fleet loss, but we have to do driver call, as operator call not allowed';
