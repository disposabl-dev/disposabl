import './Legal.web.css'
import type { ReactNode } from 'react'
import { developerName, project, supportEmail } from '../../features'
import { AppLogo } from '../AppLogo'

const privacy = '/legal/privacy'
const terms = '/legal/terms-of-use'
const deleteAccount = '/legal/delete-account'
const support = '/legal/support'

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
          <nav aria-label="Legal and support">
            <a href={privacy}>Privacy Policy</a>
            <a href={terms}>Terms of Use</a>
            <a href={deleteAccount}>Delete Account</a>
            <a href={support}>Support</a>
          </nav>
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
        <nav aria-label="Legal and support">
          <a href={privacy}>Privacy Policy</a>
          <a href={terms}>Terms of Use</a>
          <a href={deleteAccount}>Delete Account</a>
          <a href={support}>Support</a>
        </nav>
      </article>
    </main>
  )
}

export function PrivacyPolicy({ embedded = false }: { embedded?: boolean } = {}) {
  return (
    <LegalPage title="Privacy Policy" embedded={embedded}>
      <p>
        This page explains how {project.name} (operated by {developerName}) handles information when
        you create an account, build apps with AI, subscribe to a plan, upload files, or connect
        external services.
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
        processed by Google Play. Web and macOS purchases are processed securely by Stripe. We
        store subscription state and credit balances so your credits stay synced across devices; we
        never store your full payment card number.
      </p>
      <h2>AI prompts, files, and connected services</h2>
      <p>
        Prompts, uploaded files, and generated projects are stored in your workspace so we can build
        and preview your apps. Connected services such as GitHub operate strictly under the
        permissions you explicitly authorize.
      </p>
      <h2>Account deletion and your choices</h2>
      <p>
        You can permanently delete your account and workspace data directly inside the{' '}
        {project.name} app from Settings → Delete account, or review full instructions on our{' '}
        <a href={deleteAccount}>Delete Account &amp; Data</a> page. Active App Store or Google Play
        subscriptions must also be cancelled in your Apple Account or Google Play subscription
        settings to prevent future renewal charges. For questions, visit{' '}
        <a href={support}>Support</a>.
      </p>
    </LegalPage>
  )
}

export function TermsOfUse({ embedded = false }: { embedded?: boolean } = {}) {
  return (
    <LegalPage title="Terms of Use" embedded={embedded}>
      <p>
        These terms apply when you use {project.name}, provided by {developerName}. By using the
        service, you agree to these terms and our <a href={privacy}>Privacy Policy</a>.
      </p>
      <h2>Account access</h2>
      <p>
        Keep your password, session links, and API keys private. Approve a sign-in only if you
        requested it and recognize the device.
      </p>
      <h2>Subscriptions, credits, and auto-renewal</h2>
      <p>
        {project.name} offers optional auto-renewing monthly subscriptions (Lite at $5/month for
        750 monthly credits and Factory at $49/month for 10,000 monthly credits, or local
        equivalents) and optional one-time consumable credit packs ($5 once for 500 non-expiring
        credits). Payment is charged to your Apple Account, Google Play, or web payment account upon
        confirmation of purchase. Monthly subscriptions renew automatically unless cancelled at
        least 24 hours before the end of the current billing period. You can manage or cancel
        subscriptions anytime in your App Store Account Settings, Google Play Subscriptions, or web
        billing portal.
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

export function DeleteAccountPage({
  embedded = false,
  dataRequest = false,
}: {
  embedded?: boolean
  dataRequest?: boolean
} = {}) {
  return (
    <LegalPage
      title={dataRequest ? 'Data & Account Deletion' : 'Delete Account & Data'}
      embedded={embedded}
    >
      <p>
        You can permanently delete your {project.name} account (published by {developerName}) or
        request deletion of specific data at any time.
      </p>
      <h2>Delete directly in the app or on the web</h2>
      <ol>
        <li>Open {project.name} on iPhone, Android, Mac, or sign in on the web.</li>
        <li>Go to Settings.</li>
        <li>Select Delete account and confirm permanent deletion.</li>
      </ol>
      <h2>Delete specific data without deleting your account</h2>
      <p>
        You can delete individual apps, chats, and uploaded files directly inside {project.name}{' '}
        while keeping your account active. To request deletion of some or all associated data{' '}
        <strong>without</strong> deleting your account,{' '}
        {supportEmail ? (
          <>
            email <a href={`mailto:${supportEmail}`}>{supportEmail}</a>
          </>
        ) : (
          <>contact the operator of {project.name}</>
        )}{' '}
        from your registered email address (or include your username) with the subject &ldquo;Data
        deletion request — {project.name}&rdquo; and list the data you want removed. Verified
        requests are processed within 30 days.
      </p>
      <h2>Request deletion without signing in</h2>
      <p>
        If you have already uninstalled the app or can no longer access your account,{' '}
        {supportEmail ? (
          <>
            email <a href={`mailto:${supportEmail}`}>{supportEmail}</a>
          </>
        ) : (
          <>contact the operator of {project.name}</>
        )}{' '}
        from your registered email address (or include your username) with the subject &ldquo;Delete
        my {project.name} account&rdquo;. We process verified requests within 30 days.
      </p>
      <h2>What gets deleted</h2>
      <ul>
        <li>Your account profile, username, email address, and sign-in credentials.</li>
        <li>Active device sessions and desktop sign-in approvals.</li>
        <li>Workspace chats, uploaded files, generated projects, and saved preferences.</li>
        <li>Connected service tokens stored in your account.</li>
      </ul>
      <h2>What may be retained</h2>
      <ul>
        <li>
          Completed payment receipts and tax records may be retained strictly as required by
          applicable financial and tax laws.
        </li>
        <li>
          Security and abuse-prevention logs (stripped of account profile details) may be retained
          for up to 30 days.
        </li>
        <li>
          Repositories or external projects created inside your own third-party accounts (such as
          GitHub) remain under your control and are not deleted by {project.name}.
        </li>
      </ul>
      <h2>Active subscriptions</h2>
      <p>
        Deleting your account does not automatically cancel recurring App Store or Google Play
        subscriptions. Cancel any active subscription in your Apple Account or Google Play
        subscription settings to avoid future renewal charges.
      </p>
    </LegalPage>
  )
}

export function SupportPage({ embedded = false }: { embedded?: boolean } = {}) {
  return (
    <LegalPage title="Support" embedded={embedded}>
      <p>
        Need help with {project.name} by {developerName}? Here are the fastest ways to resolve
        account, billing, and privacy questions.
      </p>
      <h2>Contact support</h2>
      <p>
        {supportEmail ? (
          <>
            Email us anytime at <a href={`mailto:${supportEmail}`}>{supportEmail}</a>. Please
            include your account username and device type so we can help quickly.
          </>
        ) : (
          <>Reach out to the operator of {project.name} with your account username and device type.</>
        )}
      </p>
      <h2>Common help topics</h2>
      <ul>
        <li>
          <strong>Manage or cancel subscriptions:</strong> On iPhone or Mac, open Settings → Apple
          Account → Subscriptions. On Android, open Google Play → Profile → Payments &amp;
          subscriptions.
        </li>
        <li>
          <strong>Delete your account &amp; data:</strong> Open Settings → Delete account in the
          app, or follow our <a href={deleteAccount}>Delete Account &amp; Data</a> guide.
        </li>
        <li>
          <strong>Report an issue or AI output:</strong> Use the in-app Report button on any
          message or Settings → Feedback.
        </li>
        <li>
          <strong>Policies:</strong> Read our <a href={privacy}>Privacy Policy</a> and{' '}
          <a href={terms}>Terms of Use</a>.
        </li>
      </ul>
    </LegalPage>
  )
}
