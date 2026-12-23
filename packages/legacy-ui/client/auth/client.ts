import {
  CancelAction,
  extractEmailCode,
  mobileAuthDeepLink as kitMobileAuthDeepLink,
  parseMobileAuthDeepLink as kitParseMobileAuthDeepLink,
  useAppClient,
  useCancel,
  useDialogClose,
  type EmailAuthApi,
  type EmailFlowKind,
  type Mode,
  type Provider,
  type Social,
} from '@disposabl/kit/client/auth'
import { project } from '../../features'

export { CancelAction, extractEmailCode, useAppClient, useCancel, useDialogClose }
export type { EmailFlowKind, Mode, Provider, Social }
export type AuthApi = EmailAuthApi

export function mobileAuthDeepLink(flow: EmailFlowKind, code: string): string {
  return kitMobileAuthDeepLink(flow, code, project.scheme)
}

export function parseMobileAuthDeepLink(
  rawUrl: string,
): { flow: EmailFlowKind; code: string } | null {
  return kitParseMobileAuthDeepLink(rawUrl, project.scheme)
}
