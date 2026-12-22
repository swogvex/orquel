// Windows Hello answers, shared by main (which asks) and the lock screen (which explains them).

export const HELLO_RESULTS = [
  'Verified',
  'DeviceNotPresent',
  'NotConfiguredForUser',
  'DisabledByPolicy',
  'DeviceBusy',
  'RetriesExhausted',
  'Canceled',
] as const;
export type HelloResult = (typeof HELLO_RESULTS)[number] | 'Failed';
export const HELLO_AVAILABILITY = [
  'Available',
  'DeviceNotPresent',
  'NotConfiguredForUser',
  'DisabledByPolicy',
  'DeviceBusy',
] as const;
export type HelloAvailability = (typeof HELLO_AVAILABILITY)[number] | 'Failed';
