import { useEffect, useMemo, useState } from 'react'
import {
  type AppleListingSnapshot,
  type ListingUpdateInput,
  type PlayListingSnapshot,
  type StoreKind,
  type StoreListingSnapshot,
} from '../../lib/publishingData'
import { Badge } from '../ui/badge'
import { Banner } from '../ui/banner'
import { Button } from '../ui/button'
import { Field, FieldDescription, FieldLabel } from '../ui/field'
import { GroupedList, ListRow } from '../ui/grouped-list'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { Skeleton } from '../ui/skeleton'
import { SwitchRow } from '../ui/switch-row'
import { Textarea } from '../ui/textarea'

const BADGE_TONE_CLASS = {
  neutral: 'border-transparent bg-secondary text-muted-foreground',
  info: 'border-transparent bg-[light-dark(#eef5ff,#111f33)] text-[light-dark(#1d5fb8,#6bb3ff)]',
  success: 'border-transparent bg-[light-dark(#e7f5ed,#10261b)] text-[light-dark(#146c43,#34d399)]',
} as const

function OptionSelect({
  value,
  options,
  onChange,
  disabled,
  'aria-label': ariaLabel,
}: {
  value: string
  options: ReadonlyArray<{ value: string; label: string }>
  onChange: (next: string) => void
  disabled?: boolean
  'aria-label'?: string
}) {
  return (
    <Select
      presentation="adaptive"
      items={options.map((opt) => ({ value: opt.value, label: opt.label }))}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === 'string' && next !== value) onChange(next)
      }}
    >
      <SelectTrigger aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((opt) => (
          <SelectItem key={opt.value} value={opt.value} label={opt.label}>
            {opt.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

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
        listing.tracks?.find((t) => t.track === 'production') ?? listing.tracks?.[0]
      const firstRel = firstTrack?.releases?.[0]
      if (firstTrack) setTrack(firstTrack.track)
      setVersionCode(firstRel?.versionCodes?.[0] ?? '')
      const note =
        firstRel?.releaseNotes?.find((n) => n.language === locale)?.text ??
        firstRel?.releaseNotes?.[0]?.text ??
        ''
      setWhatsNew(note)
    }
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
            <OptionSelect
              aria-label="Store listing locale"
              value={locale}
              options={localeOptions}
              onChange={onLocaleChange}
              disabled={loading || saving}
            />
          </div>
          <div className="ds-row" style={{ gap: 8 }}>
            <Button
              variant="secondary"
              size="sm"
              disabled={loading || saving}
              onClick={onRefresh}
            >
              Refresh
            </Button>
            <Button
              variant="default"
              size="sm"
              disabled={loading || saving}
              onClick={() => void handleSave()}
            >
              {saving ? 'Saving…' : 'Save listing'}
            </Button>
          </div>
        </div>
        {store === 'apple' && isAppleListing(store, listing) && listing.versions[0] ? (
          <div className="ds-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Badge variant="secondary" className={BADGE_TONE_CLASS.neutral}>
              <span className="ds-tabular">v{listing.versions[0].versionName}</span>
            </Badge>
            <Badge variant="secondary" className={BADGE_TONE_CLASS.info}>
              {listing.versions[0].rawState}
            </Badge>
          </div>
        ) : null}
      </div>

      {loading && !listing ? (
        <div className="ds-publish-card">
          <Skeleton className="h-[38px] w-full" />
          <Skeleton className="h-[38px] w-full" />
          <Skeleton className="h-24 w-full" />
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
                  <Textarea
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
              <Textarea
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
                <Field>
                  <FieldLabel>Track</FieldLabel>
                  <OptionSelect
                    aria-label="Google Play track"
                    value={track}
                    options={trackOptions}
                    onChange={setTrack}
                  />
                </Field>
                <Field>
                  <FieldLabel>Version code</FieldLabel>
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
              <Textarea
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
                  <Field>
                    <FieldLabel>Support URL</FieldLabel>
                    <Input
                      aria-label="Support URL"
                      value={supportUrl}
                      onValueChange={setSupportUrl}
                      placeholder="https://example.com/support"
                      className="ds-publish-input"
                    />
                  </Field>
                  <Field>
                    <FieldLabel>Marketing URL</FieldLabel>
                    <Input
                      aria-label="Marketing URL"
                      value={marketingUrl}
                      onValueChange={setMarketingUrl}
                      placeholder="https://example.com"
                      className="ds-publish-input"
                    />
                  </Field>
                </div>
                <Field>
                  <FieldLabel>Privacy policy URL</FieldLabel>
                  <Input
                    aria-label="Privacy policy URL"
                    value={privacyPolicyUrl}
                    onValueChange={setPrivacyPolicyUrl}
                    placeholder="https://example.com/privacy"
                    className="ds-publish-input"
                  />
                </Field>
                <div className="ds-publish-two-col">
                  <Field>
                    <FieldLabel>Primary category</FieldLabel>
                    <Input
                      aria-label="Primary category"
                      value={primaryCategory}
                      onValueChange={setPrimaryCategory}
                      placeholder="DEVELOPER_TOOLS"
                      className="ds-publish-input ds-mono"
                    />
                  </Field>
                  <Field>
                    <FieldLabel>Secondary category</FieldLabel>
                    <Input
                      aria-label="Secondary category"
                      value={secondaryCategory}
                      onValueChange={setSecondaryCategory}
                      placeholder="PRODUCTIVITY"
                      className="ds-publish-input ds-mono"
                    />
                  </Field>
                </div>
                <Field>
                  <FieldLabel>Copyright</FieldLabel>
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
                <Field>
                  <FieldLabel>Promo video URL</FieldLabel>
                  <Input
                    aria-label="Google Play promo video URL"
                    value={videoUrl}
                    onValueChange={setVideoUrl}
                    placeholder="https://youtu.be/..."
                    className="ds-publish-input"
                  />
                  <FieldDescription>
                    Google Play requires a public or unlisted YouTube link.
                  </FieldDescription>
                </Field>
                <div className="ds-publish-two-col">
                  <Field>
                    <FieldLabel>Default language</FieldLabel>
                    <Input
                      aria-label="Default language"
                      value={defaultLanguage}
                      onValueChange={setDefaultLanguage}
                      placeholder="en-US"
                      className="ds-publish-input"
                    />
                  </Field>
                  <Field>
                    <FieldLabel>Contact phone</FieldLabel>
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
                  <Field>
                    <FieldLabel>Contact email</FieldLabel>
                    <Input
                      aria-label="Contact email"
                      value={contactEmail}
                      onValueChange={setContactEmail}
                      placeholder="support@example.com"
                      className="ds-publish-input"
                    />
                  </Field>
                  <Field>
                    <FieldLabel>Website</FieldLabel>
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
                <Textarea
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
                  <Field>
                    <FieldLabel>Demo username</FieldLabel>
                    <Input
                      aria-label="Demo account username"
                      value={demoUser}
                      onValueChange={setDemoUser}
                      placeholder="review@example.com"
                      className="ds-publish-input"
                    />
                  </Field>
                  <Field>
                    <FieldLabel>Demo password</FieldLabel>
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
                <Field>
                  <FieldLabel>First name</FieldLabel>
                  <Input
                    aria-label="Review contact first name"
                    value={contactFirstName}
                    onValueChange={setContactFirstName}
                    className="ds-publish-input"
                  />
                </Field>
                <Field>
                  <FieldLabel>Last name</FieldLabel>
                  <Input
                    aria-label="Review contact last name"
                    value={contactLastName}
                    onValueChange={setContactLastName}
                    className="ds-publish-input"
                  />
                </Field>
              </div>
              <div className="ds-publish-two-col">
                <Field>
                  <FieldLabel>Email</FieldLabel>
                  <Input
                    aria-label="Review contact email"
                    value={contactEmail}
                    onValueChange={setContactEmail}
                    className="ds-publish-input"
                  />
                </Field>
                <Field>
                  <FieldLabel>Phone</FieldLabel>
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
                          <Badge
                            variant="secondary"
                            className={
                              t.track === 'production'
                                ? BADGE_TONE_CLASS.success
                                : BADGE_TONE_CLASS.neutral
                            }
                          >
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
