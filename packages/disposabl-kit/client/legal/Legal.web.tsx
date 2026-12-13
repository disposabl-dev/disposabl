import './Legal.web.css'
import type { ReactNode } from 'react'
import { project } from '../../features'
import { AppLogo } from '../AppLogo'

const privacy = '/legal/privacy'
const terms = '/legal/terms-of-use'

export function LegalAgreement() {
  return (
    <p className="auth-agreement">
      By continuing, you agree to our
      <br />
      <a href={privacy} target="_blank" rel="noreferrer">
        Privacy Policy
      </a>
      {' and '}
      <a href={terms} target="_blank" rel="noreferrer">
        Terms of Use
      </a>
    </p>
  )
}

function LegalPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="legal-page">
      <article>
        <a href="/" className="legal-home">
          <AppLogo />
          {project.name}
        </a>
        <h1>{title}</h1>
        {children}
        <nav aria-label="Legal">
          <a href={privacy}>Privacy Policy</a>
          <a href={terms}>Terms of Use</a>
        </nav>
      </article>
    </main>
  )
}

export function PrivacyPolicy() {
  return (
    <LegalPage title="Privacy Policy">
      <p>
        This page explains how {project.name} handles information when you use an account, upload
        files, or connect another app.
      </p>
      <h2>Your account</h2>
      <p>
        When you create an account with a password, we store your username and a password hash. If
        you use Google or Apple, the provider handles your sign-in and may share a verified email
        address with us.
      </p>
      <h2>Sessions and devices</h2>
      <p>
        We use session tokens to keep you signed in. When you approve a desktop sign-in, the browser
        sends an encrypted session to the requesting computer. The approval request expires after
        five minutes.
      </p>
      <h2>Files and connected apps</h2>
      <p>
        Files you upload are associated with your account. We use Convex to run the service and may
        use a separate storage provider for files. A connected app can access information through
        the permissions you approve. Review the app’s own privacy policy before granting access.
      </p>
      <h2>Your choices</h2>
      <p>
        You can sign out on a shared device, change a password, or deny a connection request.
        Contact the operator of {project.name} with questions about your data or to request access
        or deletion.
      </p>
    </LegalPage>
  )
}

export function TermsOfUse() {
  return (
    <LegalPage title="Terms of Use">
      <p>
        These terms apply when you use {project.name}. If you disagree with them, please do not use
        the service.
      </p>
      <h2>Account access</h2>
      <p>
        Keep your password, session links and API keys private. Approve a sign-in only if you
        requested it and recognize the device. Tell the operator of {project.name} if you believe
        someone else has accessed your account.
      </p>
      <h2>Using the service</h2>
      <p>
        Use the service lawfully. Do not interfere with its operation, bypass access restrictions,
        or access another person’s account or files without permission.
      </p>
      <h2>Your content</h2>
      <p>
        Only upload content you have permission to use. You retain your rights to that content and
        allow us to store, process and deliver it to provide the service.
      </p>
      <h2>Connected apps</h2>
      <p>
        Review each permission request before allowing access. Actions performed with your API key
        or an approved connection can affect your account and data. Only share access with apps you
        trust.
      </p>
    </LegalPage>
  )
}
