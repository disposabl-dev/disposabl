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

const unavailableAndroid: Result<'androidInstallStatus'> = {
  supported: false,
  installed: false,
  installedBuild: 0,
  updateAvailable: false,
  canInstall: false,
  phase: 'idle',
  percent: 0,
  error: '',
};

const unavailableIos: Result<'iosInstallerStatus'> = {
  stage: 'unsupported',
  pin: '',
  signing: 'idle',
  signingAvailable: false,
  appleSignedIn: false,
  vpnStatus: 'not-checked',
  activeRoute: '',
  downloadPercent: 0,
  installPercent: 0,
  installed: false,
  installedBuild: 0,
  updateAvailable: false,
  activeSlug: '',
  error: '',
};

async function resolveDownloadUrl(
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

export const installerSources = {
  androidInstallStatus: ([slug, packageId, buildNumber], _store, _storage, native): Result<'androidInstallStatus'> => {
    if (!native) return unavailableAndroid;
    try {
      native.watch('installer');
      const result = native.call({ op: 'android-status', slug, packageId, buildNumber }) as Partial<Result<'androidInstallStatus'>> | null;
      if (!result || result.supported !== true) return unavailableAndroid;
      return {
        supported: true,
        installed: Boolean(result.installed),
        installedBuild: Number(result.installedBuild ?? 0),
        updateAvailable: Boolean(result.updateAvailable),
        canInstall: Boolean(result.canInstall),
        phase: String(result.phase ?? 'idle'),
        percent: Number(result.percent ?? 0),
        error: String(result.error ?? ''),
      };
    } catch {
      return unavailableAndroid;
    }
  },

  installAndroidApp: async ([slug, packageId, buildNumber, artifactUrl], store, _storage, native): Promise<Result<'installAndroidApp'>> => {
    if (!native) return unavailableAndroid;
    try {
      const target = await resolveDownloadUrl(slug, 'android', artifactUrl, buildNumber, packageId, store);
      if (!target.url) {
        return {
          ...unavailableAndroid,
          supported: true,
          phase: 'error',
          error: 'No direct APK is published for this build yet. Use the AppDrop link below or rebuild the app.',
        };
      }
      const result = await native.later({
        op: 'android-install',
        slug,
        packageId: target.packageId,
        buildNumber: target.buildNumber,
        url: target.url,
      }) as Partial<Result<'androidInstallStatus'>> | null;
      return {
        supported: true,
        installed: Boolean(result?.installed),
        installedBuild: Number(result?.installedBuild ?? 0),
        updateAvailable: Boolean(result?.updateAvailable),
        canInstall: Boolean(result?.canInstall),
        phase: String(result?.phase ?? 'downloading'),
        percent: Number(result?.percent ?? 0),
        error: String(result?.error ?? ''),
      };
    } catch (error) {
      return {
        ...unavailableAndroid,
        supported: true,
        phase: 'error',
        error: error instanceof Error ? error.message : 'Could not start Android install.',
      };
    }
  },

  openAndroidApp: ([packageId], _store, _storage, native): Result<'openAndroidApp'> => {
    if (!native) return { ok: false };
    try {
      const result = native.call({ op: 'android-open', packageId }) as { ok?: boolean } | null;
      return { ok: Boolean(result?.ok) };
    } catch {
      return { ok: false };
    }
  },

  iosInstallerStatus: ([slug, buildNumber, metadataUrl], _store, _storage, native): Result<'iosInstallerStatus'> => {
    if (!native) return unavailableIos;
    try {
      native.watch('install-pairing');
      const result = native.call({ op: 'status', slug, buildNumber, metadataUrl }) as Partial<Result<'iosInstallerStatus'>> | null;
      if (!result || typeof result.stage !== 'string') return unavailableIos;
      return {
        stage: result.stage,
        pin: String(result.pin ?? ''),
        signing: String(result.signing ?? 'idle'),
        signingAvailable: Boolean(result.signingAvailable),
        appleSignedIn: Boolean(result.appleSignedIn),
        vpnStatus: String(result.vpnStatus ?? 'not-checked'),
        activeRoute: String(result.activeRoute ?? ''),
        downloadPercent: Number(result.downloadPercent ?? 0),
        installPercent: Number(result.installPercent ?? 0),
        installed: Boolean(result.installed),
        installedBuild: Number(result.installedBuild ?? 0),
        updateAvailable: Boolean(result.updateAvailable),
        activeSlug: String(result.activeSlug ?? ''),
        error: String(result.error ?? ''),
      };
    } catch {
      return unavailableIos;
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
        error: error instanceof Error ? error.message : 'Could not prepare your signing sandbox.',
      };
    }
  },

  iosInstallerAction: async ([op, slug, appName, buildNumber, artifactUrl, metadataUrl], store, _storage, native): Promise<Result<'iosInstallerAction'>> => {
    if (!native) return unavailableIos;
    try {
      let url = artifactUrl;
      let effectiveBuild = buildNumber;
      let effectiveName = appName;
      if (op === 'install-remote') {
        const target = await resolveDownloadUrl(slug, 'ios', artifactUrl, buildNumber, '', store);
        url = target.url;
        effectiveBuild = target.buildNumber;
        if (!effectiveName) effectiveName = target.appName;
        if (!url) {
          return {
            ...unavailableIos,
            stage: 'paired',
            signing: 'error',
            error: 'No unsigned iOS build is published for this app yet. Rebuild the app or use the AppDrop link below.',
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
      }) as Partial<Result<'iosInstallerStatus'>> | null;
      if (!result || typeof result.stage !== 'string') return unavailableIos;
      return {
        stage: result.stage,
        pin: String(result.pin ?? ''),
        signing: String(result.signing ?? 'idle'),
        signingAvailable: Boolean(result.signingAvailable),
        appleSignedIn: Boolean(result.appleSignedIn),
        vpnStatus: String(result.vpnStatus ?? 'not-checked'),
        activeRoute: String(result.activeRoute ?? ''),
        downloadPercent: Number(result.downloadPercent ?? 0),
        installPercent: Number(result.installPercent ?? 0),
        installed: Boolean(result.installed),
        installedBuild: Number(result.installedBuild ?? 0),
        updateAvailable: Boolean(result.updateAvailable),
        activeSlug: String(result.activeSlug ?? ''),
        error: String(result.error ?? ''),
      };
    } catch (error) {
      return {
        ...unavailableIos,
        signing: 'error',
        error: error instanceof Error ? error.message : 'Could not run iOS installer action.',
      };
    }
  },
} satisfies Pick<
  Sources,
  | 'androidInstallStatus'
  | 'installAndroidApp'
  | 'openAndroidApp'
  | 'iosInstallerStatus'
  | 'prepareIosSigning'
  | 'iosInstallerAction'
>;
