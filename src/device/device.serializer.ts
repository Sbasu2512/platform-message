import type { Device } from '../generated/prisma/client.js';
import { TimestampUtil } from '../common/utils/timestamp.util.js';

const iso = TimestampUtil.isoOrNull;

export function toDeviceResponse(device: Device) {
  return {
    id: device.id,
    kind: device.kind,
    name: device.name,
    /** What the apps call the device id. */
    deviceId: device.signPub,
    bundle: {
      phoneId: device.phoneId,
      signPub: device.signPub,
      boxPub: device.boxPub,
      prekey: { id: device.prekeyId, pub: device.prekeyPub },
      sig: device.bundleSig,
    },
    linkedPhoneId: device.linkedPhoneId,
    createdAt: iso(device.createdAt),
    lastSeenAt: iso(device.lastSeenAt),
    revokedAt: iso(device.revokedAt),
  };
}
