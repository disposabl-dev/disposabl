// Desktop USB/Wi-Fi iPhone installer sources (macOS native Swift module + Linux/Windows helper package).
// Signing uses stateless Anisette v3 metadata with local USB/Wi-Fi device discovery and installation.
import type { Result, Sources, Store } from './app.contract.d.ts';
import { callPlatform } from './auth';

type ResolvedArtifact = {
  url: string;
  buildNumber: number;
  packageId: string;
  appName: string;
};

type SigningEndpoint = {
  metadataUrl: string;
  sandboxId: string;
};

const unavailableDesktopIos: Result<'desktopIosStatus'> = {
  supported: false,
  scanning: false,
  devices: [],
  selectedUdid: '',
  selectedName: '',
  selectedTransport: '',
  signing: 'idle',
  signingAvailable: false,
  appleSignedIn: false,
  downloadPercent: 0,
  installPercent: 0,
  installed: false,
  installedBuild: 0,
  updateAvailable: false,
  activeSlug: '',
  error: '',
};

async function resolveArtifactUrl(
  slug: string,
  platform: 'android' | 'ios',
  artifactUrl: string,
  buildNumber: number,
  packageId: string,
  store: Store,
): Promise<{ url: string; buildNumber: number; packageId: string; appName: string }> {
  if (artifactUrl) return { url: artifactUrl, buildNumber, packageId, appName: '' };
  const resolved = await callPlatform<ResolvedArtifact>('installer/internal:resolveArtifact', { appSlug: slug, platform }, store);
  return {
    url: resolved.url ?? '',
    buildNumber: resolved.buildNumber || buildNumber,
    packageId: resolved.packageId || packageId,
    appName: resolved.appName ?? '',
  };
}

function shapeDesktopStatus(result: Record<string, unknown> | null): Result<'desktopIosStatus'> {
  if (!result || result.supported !== true) return unavailableDesktopIos;
  const rawDevices = Array.isArray(result.devices) ? result.devices : [];
  const devices = rawDevices
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map(item => ({
      udid: String(item.udid ?? ''),
      name: String(item.name ?? 'iPhone'),
      transport: String(item.transport ?? ''),
    }))
    .filter(item => item.udid !== '');
  return {
    supported: true,
    scanning: Boolean(result.scanning),
    devices,
    selectedUdid: String(result.selectedUdid ?? ''),
    selectedName: String(result.selectedName ?? ''),
    selectedTransport: String(result.selectedTransport ?? ''),
    signing: String(result.signing ?? 'idle'),
    signingAvailable: Boolean(result.signingAvailable),
    appleSignedIn: Boolean(result.appleSignedIn),
    downloadPercent: Number(result.downloadPercent ?? 0),
    installPercent: Number(result.installPercent ?? 0),
    installed: Boolean(result.installed),
    installedBuild: Number(result.installedBuild ?? 0),
    updateAvailable: Boolean(result.updateAvailable),
    activeSlug: String(result.activeSlug ?? ''),
    error: String(result.error ?? ''),
  };
}

export const installerSources = {
  resolveDownloadLink: async ([slug, platform, artifactUrl], store): Promise<Result<'resolveDownloadLink'>> => {
    try {
      const target = await resolveArtifactUrl(slug, platform === 'ios' ? 'ios' : 'android', artifactUrl, 0, '', store);
      return {
        url: target.url,
        buildNumber: target.buildNumber,
        error: target.url ? '' : 'No direct build artifact is published yet. Rebuild the app to generate one.',
      };
    } catch (error) {
      return {
        url: '',
        buildNumber: 0,
        error: error instanceof Error ? error.message : 'Could not resolve build download.',
      };
    }
  },

  prepareIosSigning: async (_args, store): Promise<Result<'prepareIosSigning'>> => {
    try {
      const result = await callPlatform<SigningEndpoint>('installer/internal:prepareSigningService', {}, store);
      return {
        metadataUrl: result.metadataUrl ?? '',
        sandboxId: result.sandboxId ?? '',
        error: '',
      };
    } catch (error) {
      return {
        metadataUrl: '',
        sandboxId: '',
        error: error instanceof Error ? error.message : 'Could not load signing service settings.',
      };
    }
  },

  desktopIosStatus: ([slug, buildNumber, metadataUrl], _store, _storage, native): Result<'desktopIosStatus'> => {
    if (!native) return unavailableDesktopIos;
    try {
      native.watch('desktop-ios-installer');
      const result = native.call({ op: 'status', slug, buildNumber, metadataUrl }) as Record<string, unknown> | null;
      return shapeDesktopStatus(result);
    } catch {
      return unavailableDesktopIos;
    }
  },

  desktopIosAction: async ([op, slug, appName, buildNumber, artifactUrl, metadataUrl, udid], store, _storage, native): Promise<Result<'desktopIosAction'>> => {
    if (!native) return unavailableDesktopIos;
    try {
      let url = artifactUrl;
      let effectiveBuild = buildNumber;
      let effectiveName = appName;
      if (op === 'install-remote') {
        const target = await resolveArtifactUrl(slug, 'ios', artifactUrl, buildNumber, '', store);
        url = target.url;
        effectiveBuild = target.buildNumber;
        if (!effectiveName) effectiveName = target.appName;
        if (!url) {
          return {
            ...unavailableDesktopIos,
            supported: true,
            signing: 'error',
            error: 'No unsigned iOS build is published for this app yet. Rebuild the app first.',
          };
        }
      }
      const result = native.call({
        op,
        slug,
        appName: effectiveName,
        buildNumber: effectiveBuild,
        url,
        metadataUrl,
        udid,
      }) as Record<string, unknown> | null;
      return shapeDesktopStatus(result);
    } catch (error) {
      return {
        ...unavailableDesktopIos,
        supported: true,
        signing: 'error',
        error: error instanceof Error ? error.message : 'Could not run iPhone installer action.',
      };
    }
  },
} satisfies Pick<
  Sources,
  | 'resolveDownloadLink'
  | 'prepareIosSigning'
  | 'desktopIosStatus'
  | 'desktopIosAction'
>;
