import {
  Badge,
  Banner,
  Button,
  Field,
  GroupedList,
  Input,
  ListRow,
  Select,
  Skeleton,
  SwitchRow,
  TextArea,
} from '@disposabl/kit/client/ui'
import { useEffect, useMemo, useState } from 'react'
import {
  type AppleListingSnapshot,
  type ListingUpdateInput,
  type PlayListingSnapshot,
  type StoreKind,
  type StoreListingSnapshot,
} from '../../lib/publishingData'

function isAppleListing(
  store: StoreKind,
  listing: StoreListingSnapshot | null,
): listing is AppleListingSnapshot {
  return store === 'apple' && Boolean(listing && 'appInfo' in listing)
}

function isPlayListing(
  store: StoreKind,
  listing: StoreListingSnapshot | null,
): listing is PlayListingSnapshot {
  return store === 'play' && Boolean(listing && 'listing' in listing)
}

function CounterLabel({ label, count, max }: { label: string; count: number; max?: number }) {
  return (
    <div className="ds-publish-field-head">
      <span className="ds-publish-field-label">{label}</span>
      {max ? (
        <span className={`ds-tabular ds-publish-counter${count > max ? ' is-over' : ''}`}>
          {count}/{max}
        </span>
      ) : null}
    </div>
  )
}

export function PublishListingPanel({
  store,
  locale,
  onLocaleChange,
  listing,
  loading,
  saving,
  onRefresh,
  onSave,
}: {
  store: StoreKind
  locale: string
  onLocaleChange: (next: string) => void
  listing: StoreListingSnapshot | null
  loading: boolean
  saving: boolean
  onRefresh: () => void
  onSave: (input: ListingUpdateInput) => Promise<void>
}) {
  const [title, setTitle] = useState('')
  const [subtitle, setSubtitle] = useState('')
  const [promotionalText, setPromotionalText] = useState('')
  const [shortDescription, setShortDescription] = useState('')
  const [keywords, setKeywords] = useState('')
  const [description, setDescription] = useState('')
  const [whatsNew, setWhatsNew] = useState('')
  const [supportUrl, setSupportUrl] = useState('')
  const [marketingUrl, setMarketingUrl] = useState('')
  const [privacyPolicyUrl, setPrivacyPolicyUrl] = useState('')
  const [videoUrl, setVideoUrl] = useState('')
  const [defaultLanguage, setDefaultLanguage] = useState('en-US')
  const [primaryCategory, setPrimaryCategory] = useState('')
  const [secondaryCategory, setSecondaryCategory] = useState('')
  const [copyright, setCopyright] = useState('')
  const [reviewNotes, setReviewNotes] = useState('')
  const [demoRequired, setDemoRequired] = useState(false)
  const [demoUser, setDemoUser] = useState('')
  const [demoPassword, setDemoPassword] = useState('')
  const [contactFirstName, setContactFirstName] = useState('')
  const [contactLastName, setContactLastName] = useState('')
  const [contactEmail, setContactEmail] = useState('')
  const [contactPhone, setContactPhone] = useState('')
  const [contactWebsite, setContactWebsite] = useState('')
  const [track, setTrack] = useState('production')
  const [versionCode, setVersionCode] = useState('')

  useEffect(() => {
    if (!listing) return
    if (isAppleListing(store, listing)) {
      setTitle(listing.appInfo?.name ?? '')
      setSubtitle(listing.appInfo?.subtitle ?? '')
      setPrivacyPolicyUrl(listing.appInfo?.privacyPolicyUrl ?? '')
      setPrimaryCategory(listing.primaryCategory ?? '')
      setSecondaryCategory(listing.secondaryCategory ?? '')
      setPromotionalText(listing.versionLocalization?.promotionalText ?? '')
      setKeywords(listing.versionLocalization?.keywords ?? '')
      setDescription(listing.versionLocalization?.description ?? '')
      setWhatsNew(listing.versionLocalization?.whatsNew ?? '')
      setSupportUrl(listing.versionLocalization?.supportUrl ?? '')
      setMarketingUrl(listing.versionLocalization?.marketingUrl ?? '')
      setReviewNotes(listing.reviewDetail?.notes ?? '')
      setDemoRequired(Boolean(listing.reviewDetail?.demoAccountRequired))
      setDemoUser(listing.reviewDetail?.demoAccountName ?? '')
      setDemoPassword('')
      setContactFirstName(listing.reviewDetail?.contactFirstName ?? '')
      setContactLastName(listing.reviewDetail?.contactLastName ?? '')
      setContactEmail(listing.reviewDetail?.contactEmail ?? '')
      setContactPhone(listing.reviewDetail?.contactPhone ?? '')
      setCopyright('')
    } else if (isPlayListing(store, listing)) {
      setTitle(listing.listing?.title ?? '')
      setShortDescription(listing.listing?.shortDescription ?? '')
      setDescription(listing.listing?.fullDescription ?? '')
      setVideoUrl(listing.listing?.video ?? '')
      setDefaultLanguage(listing.details?.defaultLanguage ?? locale)
      setContactEmail(listing.details?.contactEmail ?? '')
      setContactPhone(listing.details?.contactPhone ?? '')
      setContactWebsite(listing.details?.contactWebsite ?? '')
      const firstTrack =
        listing.tracks?.find((t) => t.track === track) ??
        listing.tracks?.find((t) => t.track === 'production') ??
        listing.tracks?.[0]
      const firstRel = firstTrack?.releases?.[0]
      if (firstTrack && firstTrack.track !== track) setTrack(firstTrack.track)
      setVersionCode(firstRel?.versionCodes?.[0] ?? '')
      const note =
        firstRel?.releaseNotes?.find((n) => n.language === locale)?.text ??
        firstRel?.releaseNotes?.[0]?.text ??
        ''
      setWhatsNew(note)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listing, store, locale])

  const localeOptions = useMemo(() => {
    const base = new Set<string>(['en-US', locale])
    for (const loc of listing?.locales ?? []) {
      if (loc) base.add(loc)
    }
    return [...base].map((value) => ({ value, label: value }))
  }, [listing?.locales, locale])

  const trackOptions = useMemo(() => {
    if (!isPlayListing(store, listing) || !listing.tracks?.length) {
      return [
        { value: 'production', label: 'Production' },
        { value: 'internal', label: 'Internal' },
        { value: 'alpha', label: 'Closed testing' },
        { value: 'beta', label: 'Open testing' },
      ]
    }
    return listing.tracks.map((t) => ({ value: t.track, label: t.track }))
  }, [listing, store])

  const handleSave = async () => {
    if (store === 'apple') {
      await onSave({
        store: 'apple',
        locale,
        title: title.trim() || undefined,
        subtitle: subtitle.trim() || undefined,
        promotionalText: promotionalText.trim() || undefined,
        keywords: keywords.trim() || undefined,
        description: description.trim() || undefined,
        whatsNew: whatsNew.trim() || undefined,
        supportUrl: supportUrl.trim() || undefined,
        marketingUrl: marketingUrl.trim() || undefined,
        privacyPolicyUrl: privacyPolicyUrl.trim() || undefined,
        primaryCategory: primaryCategory.trim() || undefined,
        secondaryCategory: secondaryCategory.trim() || undefined,
        copyright: copyright.trim() || undefined,
        reviewNotes: reviewNotes.trim() || undefined,
        demoAccountRequired: demoRequired,
        demoAccountName: demoUser.trim() || undefined,
        ...(demoPassword ? { demoAccountPassword: demoPassword } : {}),
        contactFirstName: contactFirstName.trim() || undefined,
        contactLastName: contactLastName.trim() || undefined,
        contactEmail: contactEmail.trim() || undefined,
        contactPhone: contactPhone.trim() || undefined,
      })
      setDemoPassword('')
      return
    }
    await onSave({
      store: 'play',
      locale,
      title: title.trim() || undefined,
      shortDescription: shortDescription.trim() || undefined,
      description: description.trim() || undefined,
      videoUrl: videoUrl.trim(),
      defaultLanguage: defaultLanguage.trim() || undefined,
      contactEmail: contactEmail.trim() || undefined,
      contactPhone: contactPhone.trim() || undefined,
      contactWebsite: contactWebsite.trim() || undefined,
      ...(whatsNew.trim()
        ? {
            whatsNew: whatsNew.trim(),
            track,
            ...(versionCode.trim() ? { versionCode: versionCode.trim() } : {}),
          }
        : {}),
    })
  }

  return (
    <div className="ds-col" style={{ gap: 12 }}>
      <div className="ds-publish-card">
        <div className="ds-row-between" style={{ gap: 8 }}>
          <div style={{ minWidth: 128 }}>
            <Select
              aria-label="Store listing locale"
              value={locale}
              options={localeOptions}
              onChange={onLocaleChange}
              disabled={loading || saving}
            />
          </div>
          <div className="ds-row" style={{ gap: 8 }}>
            <Button
              label="Refresh"
              variant="secondary"
              size="sm"
              disabled={loading || saving}
              onClick={onRefresh}
            />
            <Button
              label={saving ? 'Saving…' : 'Save listing'}
              variant="primary"
              size="sm"
              loading={saving}
              disabled={loading || saving}
              onClick={() => void handleSave()}
            />
          </div>
        </div>
        {store === 'apple' && isAppleListing(store, listing) && listing.versions[0] ? (
          <div className="ds-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Badge tone="neutral">
              <span className="ds-tabular">v{listing.versions[0].versionName}</span>
            </Badge>
            <Badge tone="info">{listing.versions[0].rawState}</Badge>
          </div>
        ) : null}
      </div>

      {loading && !listing ? (
        <div className="ds-publish-card">
          <Skeleton height={38} />
          <Skeleton height={38} />
          <Skeleton height={96} />
        </div>
      ) : (
        <>
          <div className="ds-publish-card">
            <span className="ds-publish-section-title">Store copy</span>
            <Field>
              <CounterLabel
                label={store === 'apple' ? 'App name' : 'Title'}
                count={title.length}
                max={30}
              />
              <Input
                aria-label={store === 'apple' ? 'App name' : 'Title'}
                value={title}
                onValueChange={(v) => setTitle(v.slice(0, 30))}
                placeholder="Disposabl"
                className="ds-publish-input"
              />
            </Field>

            {store === 'apple' ? (
              <>
                <Field>
                  <CounterLabel label="Subtitle" count={subtitle.length} max={30} />
                  <Input
                    aria-label="Subtitle"
                    value={subtitle}
                    onValueChange={(v) => setSubtitle(v.slice(0, 30))}
                    placeholder="Apps, Games & AI Agents"
                    className="ds-publish-input"
                  />
                </Field>
                <Field>
                  <CounterLabel label="Promotional text" count={promotionalText.length} max={170} />
                  <TextArea
                    aria-label="Promotional text"
                    value={promotionalText}
                    onValueChange={(v) => setPromotionalText(v.slice(0, 170))}
                    placeholder="Updated anytime without a new build"
                    className="ds-publish-textarea"
                  />
                </Field>
                <Field>
                  <CounterLabel label="Keywords" count={keywords.length} max={100} />
                  <Input
                    aria-label="Keywords"
                    value={keywords}
                    onValueChange={(v) => setKeywords(v.slice(0, 100))}
                    placeholder="app builder,ai coder,game maker,iphone duo"
                    className="ds-publish-input"
                  />
                </Field>
              </>
            ) : (
              <Field>
                <CounterLabel label="Short description" count={shortDescription.length} max={80} />
                <Input
                  aria-label="Short description"
                  value={shortDescription}
                  onValueChange={(v) => setShortDescription(v.slice(0, 80))}
                  placeholder="Build apps, games & AI agents from your phone."
                  className="ds-publish-input"
                />
              </Field>
            )}

            <Field>
              <CounterLabel
                label={store === 'apple' ? 'Description' : 'Full description'}
                count={description.length}
                max={4000}
              />
              <TextArea
                aria-label={store === 'apple' ? 'Description' : 'Full description'}
                value={description}
                onValueChange={(v) => setDescription(v.slice(0, 4000))}
                placeholder="Describe what users can build and ship."
                className="ds-publish-textarea ds-publish-textarea-lg"
              />
            </Field>
          </div>

          <div className="ds-publish-card">
            <span className="ds-publish-section-title">
              {store === 'apple' ? "What's new & links" : 'Release notes & links'}
            </span>
            {store === 'play' ? (
              <div className="ds-publish-two-col">
                <Field label="Track">
                  <Select
                    aria-label="Google Play track"
                    value={track}
                    options={trackOptions}
                    onChange={setTrack}
                  />
                </Field>
                <Field label="Version code">
                  <Input
                    aria-label="Version code"
                    value={versionCode}
                    onValueChange={setVersionCode}
                    placeholder="Latest"
                    className="ds-publish-input ds-mono"
                  />
                </Field>
              </div>
            ) : null}

            <Field>
              <CounterLabel
                label="What's new"
                count={whatsNew.length}
                max={store === 'apple' ? 4000 : 500}
              />
              <TextArea
                aria-label="Listing What's New"
                value={whatsNew}
                onValueChange={(v) => setWhatsNew(v.slice(0, store === 'apple' ? 4000 : 500))}
                placeholder="Highlights in this release"
                className="ds-publish-textarea"
              />
            </Field>

            {store === 'apple' ? (
              <>
                <div className="ds-publish-two-col">
                  <Field label="Support URL">
                    <Input
                      aria-label="Support URL"
                      value={supportUrl}
                      onValueChange={setSupportUrl}
                      placeholder="https://example.com/support"
                      className="ds-publish-input"
                    />
                  </Field>
                  <Field label="Marketing URL">
                    <Input
                      aria-label="Marketing URL"
                      value={marketingUrl}
                      onValueChange={setMarketingUrl}
                      placeholder="https://example.com"
                      className="ds-publish-input"
                    />
                  </Field>
                </div>
                <Field label="Privacy policy URL">
                  <Input
                    aria-label="Privacy policy URL"
                    value={privacyPolicyUrl}
                    onValueChange={setPrivacyPolicyUrl}
                    placeholder="https://example.com/privacy"
                    className="ds-publish-input"
                  />
                </Field>
                <div className="ds-publish-two-col">
                  <Field label="Primary category">
                    <Input
                      aria-label="Primary category"
                      value={primaryCategory}
                      onValueChange={setPrimaryCategory}
                      placeholder="DEVELOPER_TOOLS"
                      className="ds-publish-input ds-mono"
                    />
                  </Field>
                  <Field label="Secondary category">
                    <Input
                      aria-label="Secondary category"
                      value={secondaryCategory}
                      onValueChange={setSecondaryCategory}
                      placeholder="PRODUCTIVITY"
                      className="ds-publish-input ds-mono"
                    />
                  </Field>
                </div>
                <Field label="Copyright">
                  <Input
                    aria-label="Copyright"
                    value={copyright}
                    onValueChange={setCopyright}
                    placeholder="2026 Disposabl"
                    className="ds-publish-input"
                  />
                </Field>
              </>
            ) : (
              <>
                <Field
                  label="Promo video URL"
                  hint="Google Play requires a public or unlisted YouTube link."
                >
                  <Input
                    aria-label="Google Play promo video URL"
                    value={videoUrl}
                    onValueChange={setVideoUrl}
                    placeholder="https://youtu.be/..."
                    className="ds-publish-input"
                  />
                </Field>
                <div className="ds-publish-two-col">
                  <Field label="Default language">
                    <Input
                      aria-label="Default language"
                      value={defaultLanguage}
                      onValueChange={setDefaultLanguage}
                      placeholder="en-US"
                      className="ds-publish-input"
                    />
                  </Field>
                  <Field label="Contact phone">
                    <Input
                      aria-label="Contact phone"
                      value={contactPhone}
                      onValueChange={setContactPhone}
                      placeholder="+1 555 010 0200"
                      className="ds-publish-input"
                    />
                  </Field>
                </div>
                <div className="ds-publish-two-col">
                  <Field label="Contact email">
                    <Input
                      aria-label="Contact email"
                      value={contactEmail}
                      onValueChange={setContactEmail}
                      placeholder="support@example.com"
                      className="ds-publish-input"
                    />
                  </Field>
                  <Field label="Website">
                    <Input
                      aria-label="Contact website"
                      value={contactWebsite}
                      onValueChange={setContactWebsite}
                      placeholder="https://example.com"
                      className="ds-publish-input"
                    />
                  </Field>
                </div>
              </>
            )}
          </div>

          {store === 'apple' ? (
            <div className="ds-publish-card">
              <span className="ds-publish-section-title">App Review details</span>
              <Field>
                <CounterLabel label="Reviewer notes" count={reviewNotes.length} max={4000} />
                <TextArea
                  aria-label="Listing reviewer notes"
                  value={reviewNotes}
                  onValueChange={(v) => setReviewNotes(v.slice(0, 4000))}
                  placeholder="Instructions for Apple reviewers"
                  className="ds-publish-textarea"
                />
              </Field>
              <SwitchRow
                title="Sign-in required"
                subtitle="Provide a demo account for App Review."
                checked={demoRequired}
                onCheckedChange={setDemoRequired}
              />
              {demoRequired ? (
                <div className="ds-publish-two-col">
                  <Field label="Demo username">
                    <Input
                      aria-label="Demo account username"
                      value={demoUser}
                      onValueChange={setDemoUser}
                      placeholder="review@example.com"
                      className="ds-publish-input"
                    />
                  </Field>
                  <Field label="Demo password">
                    <Input
                      aria-label="Demo account password"
                      value={demoPassword}
                      onValueChange={setDemoPassword}
                      placeholder={
                        isAppleListing(store, listing) &&
                        listing.reviewDetail?.hasDemoAccountPassword
                          ? 'Saved (leave blank to keep)'
                          : 'Enter password'
                      }
                      className="ds-publish-input"
                    />
                  </Field>
                </div>
              ) : null}
              <div className="ds-publish-two-col">
                <Field label="First name">
                  <Input
                    aria-label="Review contact first name"
                    value={contactFirstName}
                    onValueChange={setContactFirstName}
                    className="ds-publish-input"
                  />
                </Field>
                <Field label="Last name">
                  <Input
                    aria-label="Review contact last name"
                    value={contactLastName}
                    onValueChange={setContactLastName}
                    className="ds-publish-input"
                  />
                </Field>
              </div>
              <div className="ds-publish-two-col">
                <Field label="Email">
                  <Input
                    aria-label="Review contact email"
                    value={contactEmail}
                    onValueChange={setContactEmail}
                    className="ds-publish-input"
                  />
                </Field>
                <Field label="Phone">
                  <Input
                    aria-label="Review contact phone"
                    value={contactPhone}
                    onValueChange={setContactPhone}
                    className="ds-publish-input"
                  />
                </Field>
              </div>
            </div>
          ) : isPlayListing(store, listing) && listing.tracks?.length ? (
            <div className="ds-publish-card">
              <span className="ds-publish-section-title">Tracks</span>
              <GroupedList>
                {listing.tracks.map((t) => {
                  const top = t.releases[0]
                  return (
                    <ListRow
                      key={t.track}
                      title={t.track}
                      subtitle={
                        top
                          ? `${top.name || top.versionCodes.join(', ')} · ${top.status}`
                          : 'No releases'
                      }
                      trailing={
                        top?.versionCodes[0] ? (
                          <Badge tone={t.track === 'production' ? 'success' : 'neutral'}>
                            <span className="ds-tabular">#{top.versionCodes[0]}</span>
                          </Badge>
                        ) : undefined
                      }
                    />
                  )
                })}
              </GroupedList>
            </div>
          ) : (
            <Banner
              tone="info"
              title="Direct Play Console sync"
              description="Edits commit straight through the Google Play Publishing API without leaving Disposabl."
            />
          )}
        </>
      )}
    </div>
  )
}
