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
    const p = JSON.parse(await NearbyInstaller.scanDevices()) as Omit<
      NearbyScanResult,
      'nativeAvailable'
    >
    return {
      devices: Array.isArray(p.devices) ? p.devices : [],
      identities: Array.isArray(p.identities) ? p.identities : [],
      hasDevicectl: Boolean(p.hasDevicectl),
      hasAdb: Boolean(p.hasAdb),
      provisioningCount: Number(p.provisioningCount) || 0,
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

async function runAction(
  step: string,
  fallback: string,
  fn: () => Promise<string>,
): Promise<NearbyActionResult> {
  try {
    return JSON.parse(await fn()) as NearbyActionResult
  } catch (err) {
    return { ok: false, step, message: err instanceof Error ? err.message : fallback }
  }
}

export const installToNearbyDevice = (
  platform: 'ios' | 'android',
  deviceId: string,
  artifactUrl: string,
  signingIdentity: string,
) =>
  runAction('install', 'Installation failed.', () =>
    NearbyInstaller.installToDevice(platform, deviceId, artifactUrl, signingIdentity),
  )

export const pairNearbyAndroidWifi = (address: string, code: string) =>
  runAction('pair', 'WiFi pairing failed.', () => NearbyInstaller.pairAndroidWifi(address, code))
