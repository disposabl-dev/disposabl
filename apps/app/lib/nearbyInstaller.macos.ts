import { NearbyInstaller } from '../native/NearbyInstaller/NearbyInstaller.swift'
import type { NearbyActionResult, NearbyScanResult } from './nearbyInstaller'

export type {
  LocalSigningIdentity,
  NearbyActionResult,
  NearbyDevice,
  NearbyScanResult,
} from './nearbyInstaller'

export async function scanNearbyDevices(): Promise<NearbyScanResult> {
  try {
    const raw = await NearbyInstaller.scanDevices()
    const parsed = JSON.parse(raw) as Omit<NearbyScanResult, 'nativeAvailable'>
    return {
      devices: Array.isArray(parsed.devices) ? parsed.devices : [],
      identities: Array.isArray(parsed.identities) ? parsed.identities : [],
      hasDevicectl: Boolean(parsed.hasDevicectl),
      hasAdb: Boolean(parsed.hasAdb),
      provisioningCount: Number(parsed.provisioningCount) || 0,
      nativeAvailable: true,
    }
  } catch {
    return {
      devices: [],
      identities: [],
      hasDevicectl: false,
      hasAdb: false,
      provisioningCount: 0,
      nativeAvailable: false,
    }
  }
}

export async function installToNearbyDevice(
  platform: 'ios' | 'android',
  deviceId: string,
  artifactUrl: string,
  signingIdentity: string,
): Promise<NearbyActionResult> {
  try {
    const raw = await NearbyInstaller.installToDevice(
      platform,
      deviceId,
      artifactUrl,
      signingIdentity,
    )
    return JSON.parse(raw) as NearbyActionResult
  } catch (err) {
    return {
      ok: false,
      step: 'install',
      message: err instanceof Error ? err.message : 'Installation failed.',
    }
  }
}

export async function pairNearbyAndroidWifi(
  address: string,
  code: string,
): Promise<NearbyActionResult> {
  try {
    const raw = await NearbyInstaller.pairAndroidWifi(address, code)
    return JSON.parse(raw) as NearbyActionResult
  } catch (err) {
    return {
      ok: false,
      step: 'pair',
      message: err instanceof Error ? err.message : 'WiFi pairing failed.',
    }
  }
}
