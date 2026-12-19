export type NearbyDevice = {
  id: string
  name: string
  platform: 'ios' | 'android'
  model: string
  osVersion: string
  transport: 'wifi' | 'usb'
  paired: boolean
}

export type LocalSigningIdentity = {
  id: string
  label: string
  teamId: string
}

export type NearbyScanResult = {
  devices: NearbyDevice[]
  identities: LocalSigningIdentity[]
  hasDevicectl: boolean
  hasAdb: boolean
  provisioningCount: number
  nativeAvailable: boolean
}

export type NearbyActionResult = {
  ok: boolean
  step: string
  message: string
}

export async function scanNearbyDevices(): Promise<NearbyScanResult> {
  return {
    devices: [],
    identities: [],
    hasDevicectl: false,
    hasAdb: false,
    provisioningCount: 0,
    nativeAvailable: false,
  }
}

export async function installToNearbyDevice(
  _platform: 'ios' | 'android',
  _deviceId: string,
  _artifactUrl: string,
  _signingIdentity: string,
): Promise<NearbyActionResult> {
  return {
    ok: false,
    step: 'unsupported',
    message: 'Open Disposabl on macOS to sign and install directly to nearby devices.',
  }
}

export async function pairNearbyAndroidWifi(
  _address: string,
  _code: string,
): Promise<NearbyActionResult> {
  return {
    ok: false,
    step: 'unsupported',
    message: 'WiFi ADB pairing is available in the Disposabl macOS app.',
  }
}
