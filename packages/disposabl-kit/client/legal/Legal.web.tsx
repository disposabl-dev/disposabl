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

function LegalPage({
  title,
  embedded = false,
  children,
}: {
  title: string
  embedded?: boolean
  children: ReactNode
}) {
  if (embedded) {
    return (
      <div className="legal-page is-embedded">
        <article>
          <h1>{title}</h1>
          {children}
        </article>
      </div>
    )
  }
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

export function PrivacyPolicy({ embedded = false }: { embedded?: boolean } = {}) {
  return (
    <LegalPage title="Privacy Policy" embedded={embedded}>
      <p>
        This page explains how {project.name} handles information when you create an account, build
        apps with AI, subscribe to a plan, upload files, or connect external services.
      </p>
      <h2>Your account</h2>
      <p>
        When you create an account with a password, we store your username and a password hash. If
        you sign in with Apple or Google, the provider handles authentication and may share a
        verified email address with us.
      </p>
      <h2>Sessions and devices</h2>
      <p>
        We use encrypted session tokens to keep you signed in across iPhone, iPhone Duo, Android,
        macOS, and web. Desktop sign-in approval links expire after five minutes.
      </p>
      <h2>Billing and subscriptions</h2>
      <p>
        Purchases made on iOS are processed by Apple App Store and purchases made on Android are
        processed by Google Play. Web and macOS purchases are processed by Stripe through Autumn. We
        store subscription state and credit balances so your credits stay synced across devices; we
        never store your full payment card number.
      </p>
      <h2>AI prompts, files, and connected services</h2>
      <p>
        Prompts, uploaded files, and generated projects are stored in your workspace using Convex
        and cloud sandboxes to build and preview your apps. Connected services such as GitHub or
        Convex operate strictly under the permissions you explicitly authorize.
      </p>
      <h2>Account deletion and your choices</h2>
      <p>
        You can delete your account and workspace data directly inside the {project.name} app at
        any time from Account settings (or by contacting the operator of {project.name}). Deleting
        your account permanently removes your profile, sessions, workspace chats, and projects.
        Active App Store or Google Play subscriptions must also be cancelled in your Apple Account or
        Google Play subscription settings to prevent future renewal charges.
      </p>
    </LegalPage>
  )
}

export function TermsOfUse({ embedded = false }: { embedded?: boolean } = {}) {
  return (
    <LegalPage title="Terms of Use" embedded={embedded}>
      <p>
        These terms apply when you use {project.name}. By using the service, you agree to these
        terms and our Privacy Policy.
      </p>
      <h2>Account access</h2>
      <p>
        Keep your password, session links, and API keys private. Approve a sign-in only if you
        requested it and recognize the device.
      </p>
      <h2>Subscriptions, credits, and auto-renewal</h2>
      <p>
        {project.name} offers optional auto-renewing monthly subscriptions (Starter at $5/month for
        750 monthly credits and Pro at $49/month for 10,000 monthly credits, or local equivalents)
        and optional one-time consumable credit packs ($5 once for 500 non-expiring credits).
        Payment is charged to your Apple Account, Google Play, or web payment account upon confirmation
        of purchase. Monthly subscriptions renew automatically unless cancelled at least 24 hours
        before the end of the current billing period. You can manage or cancel subscriptions
        anytime in your App Store Account Settings, Google Play Subscriptions, or web billing
        portal.
      </p>
      <h2>AI-generated output and acceptable use</h2>
      <p>
        Use the service lawfully and respectfully. You are responsible for reviewing AI-generated
        apps and code before publishing or sharing them. Do not use {project.name} to create
        harmful, illegal, or abusive content. You may report objectionable AI output at any time
        using the in-app Report button.
      </p>
      <h2>Your content and code ownership</h2>
      <p>
        You retain ownership of the prompts, assets, and code you create with {project.name}, and
        grant us permission to host, build, and display them as needed to provide the service.
      </p>
    </LegalPage>
  )
}
