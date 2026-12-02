---
name: disposabl-product-craft
description: Design the core journey, screen states, platform-specific workflows, and discoverable public pages for a Disposabl app or website. Use during Studio planning and when improving onboarding, engagement, or developer adoption.
---

# Disposabl Product Craft

Read `disposabl.json` first. Preserve the selected platforms and features. Record the decisions below in the Studio brief or use the relevant sections directly for an existing feature.

## Strategy and the first 15 seconds

- State who arrives, what they are trying to do right now, and what observable result proves the product works for them.
- Give the first screen one primary action. Put the result on the first path and aim for 15 seconds of ordinary use. For longer jobs, deliver a useful preview or meaningful progress within that time.
- Give first-time users a realistic editable example, prefilled values, a sandbox dataset, or demo mode. Keep the path to using their own data visible.
- Label examples as samples. Keep sample records out of user accounts, analytics, and billing unless the person explicitly saves or imports them.
- Lead with value. Ask for sign-in at the point it enables a real benefit, subject to authorization needs. Preserve the user's intended destination through sign-in.
- Name the return loop as an action, payoff, and reason to return. Make the next visit useful with saved work, a meaningful change, or an appropriate next task.
- Prefer a durable outcome such as a saved project or improved skill. Add reminders, streaks, or social mechanics only when they fit the job.
- Give each screen one sentence a user would say, such as “I want to see where this build failed.”
- Map arrival, action, result, next move, and exit. Route secondary jobs to their own screens or a disclosure. Keep cancel and back predictable.

## Design every meaningful state

| State | Visible behavior | Acceptance example |
| --- | --- | --- |
| First-Run | Start from a useful default, a labeled sample, or a short guided action. Ask for permission when its benefit is clear. | A new user can perform the primary action and dismiss any guidance. |
| Empty | Explain the particular absence and provide a next step. Keep voluntary empty workspaces usable. | A search with no matches offers to clear filters. |
| Loading | Reserve the content's space. Keep navigation and available context usable. Announce progress when meaningful and prevent duplicate submission. | A slow save preserves the draft and indicates that it is saving. |
| Error | Say what failed and offer a valid recovery. Preserve safe input and context across retries. | A network interruption leaves the draft intact and Retry works. |
| Active | Show real results, status, and the next sensible action. Keep state consistent across navigation and reload. | An edited result is visible immediately and survives a reload. |

Distinguish first launch, no user data, filtered zero, denied access, offline, and failed requests when the recovery differs. Reuse existing progress and error conventions.

For mutations, identify what confirms success, when the visible state changes, and what an interrupted or repeated action does. Reconcile optimistic UI with the real outcome.

Keep existing content visible during background refresh. Design loading and errors around the scope that failed, such as a row or a detail panel.

## Web-only, B2B SaaS, and developer infrastructure

Use this for web-only products, B2B SaaS, and developer infrastructure. Give a simple site a real conversion path. Put the current project, next action, and status first in a signed-in workspace.

### Positioning and proof

Use this positioning formula in the brief.

> For [buyer] who [trigger moment], [Name] is the [category] that [measurable result], unlike [named alternative], which [specific limitation].

The hero `h1` is the result clause in the buyer's words. The subhead gives the category and differentiator. Demonstrate the result in the first viewport with an interactive sample, working search, playground, or editable request with output.

For developer-facing products, use interactive snippet tabs labeled **CLI · TypeScript · cURL · MCP** for the enabled surfaces. Run one real rate-limited call and display its response. Use a clearly labeled **Recorded run** from a real invocation if live execution is unavailable. Put a copyable quickstart next to the proof.

### Competitor landscape and pricing

- For B2B and infrastructure, compare **3–5 named real alternatives**, including a concrete DIY approach, across **6–8 buyer decision rows**. Use a semantic table with `caption` and `th scope="col"` for column headings. Verify dated claims in primary docs and label an unknown cell **Unverified (as of YYYY-MM)**.
- Derive tiers from the real marginal cost driver. Name the metered unit, enforce the free-tier limit, explain Pro usage and limits, and specify the Enterprise offer. Show currency, billing interval, included usage, and plan action.
- Show real prices supplied by the user or drawn from the configured offers when `payments` is enabled. Without supplied prices and with payments off, show tier structure and enforced free-tier limits under **Preview pricing — not yet billed**. Require configured offers before presenting an enabled paid tier.

### One domain, many surfaces

- Define 3–5 core nouns and verbs once. Give CLI, REST, TypeScript SDK, and MCP the same operation names and semantics across enabled surfaces. Use one domain model and consistent input, permission, result, and error behavior. Publish a parity table in `/docs` with rows for operations and columns for surfaces.
- With `authentication` off, put enabled API, MCP, and CLI behind a labeled **anonymous, rate-limited demo** tier with sample data. Keep it isolated from private data and user mutations. Name enabling `authentication` in the handoff as the step for account-backed usage.
- Derive snippets, connection instructions, imports, and plugin names from generated interfaces. Execute the published path with a clean client and show the expected response or next screen. Use public demo credentials only and keep private keys and data out of examples.
- Explain who operates the service, where data goes, and the deployment or retention boundaries that affect the buyer. Link the actual docs, status, security, and support pages that exist.
- For a native product, use the web front door to lead users to the supported device or browser experience.

## Consumer mobile and desktop

Use this when `ios`, `android`, `macos`, `windows`, or `linux` is enabled. Keep the same product job across hosts and adapt its navigation and controls.

- Put everyday actions in a calm default surface. Move low-frequency controls, advanced configuration, and developer details into clearly named secondary views.
- On phones, use the system back or dismiss behavior, safe areas, appropriately sized controls, and layouts that work when the keyboard opens. Keep the current action visible or reachable.
- On desktop, account for resizable windows, multiple input devices, keyboard traversal and shortcuts, and persistent context. Use the wider space for a list plus detail when both help the task.
- Ask for OS permission immediately before the feature needs it. Give a useful recovery when the person denies it or later revokes it.
- If `authentication` is enabled, put account deletion in Account or Settings. Use a real deletion flow with confirmation, outcome, and honest data-retention language. Where Play requires it, provide an outside-the-app web request path as well. Verify the current requirements for account creation. [Apple account deletion](https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion/) · [Google Play account deletion](https://support.google.com/googleplay/android-developer/answer/13327111)
- Review the target storefront, distribution channel, and product category for payments and installation. Use native purchase and restore as required by the target storefront. Keep external billing or sideload calls to action out of storefronts where the policy disallows them. Require confirmed eligibility and program setup before adding exceptions. [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) · [Google Play payments](https://support.google.com/googleplay/android-developer/answer/9858738)
- Test canceling sign-in, reentry after a restart, expiry, and separation between accounts. Where billing is enabled, test purchase cancellation and the resulting entitlement using authorized test environments.

## SEO, answer engines, and generative discovery

Apply to public indexable web content. Keep account pages and private datasets out of public render output. Treat crawler metadata as discovery, never access control.

### SEO · deliver useful public HTML

- Default public routes to `render=build` for Convex static hosting. Supply `pages=` for enumerable parameterized routes. Use `render=request` or `render=cached` only with a deployed Exact dynamic renderer. Keep personal workspace data behind authentication and client rendering.
- Publish `/`, `/pricing`, `/docs`, `/docs/<surface>` for each enabled surface, one `/compare/<alternative>` for the strongest competitor, and `/changelog` for public B2B products.
- Ship root-level static `/sitemap.xml`, `/robots.txt`, and `/llms.txt` with the web output. List canonical public routes in the sitemap. Allow public pages and disallow private workspace paths in robots. Give `/llms.txt` a plain-Markdown summary, pricing unit, and docs index.
- Render a **1200×630** Open Graph share image at build time from the brand SVG and hero headline. Reference the generated rectangle’s public URL from the route head. Reserve the square app icon for launcher and manifest assets.
- Give each public route a Contract `head` with its title, description, share image, and canonical. This is a complete example.

```contract
routes nav
  home "/" render=build

component Buildroom
  view
    main
      head title="Build logs for app teams | Buildroom" description="Find the failing step in an app build and share the relevant log." image="https://example.com/assets/buildroom-share.png" canonical="https://example.com/"
      h1 "Find the failing step in a build"
```

- Exact emits the canonical, Open Graph, and Twitter tags from those fields. Reserve `app.json` `host.web.head` for supported site-wide extras such as JSON-LD, preconnects, and additional allowed meta. Exact rejects overrides of its own tags there.
- Build an HTML landmark structure with `header`, labeled `nav`, `main`, labeled `section` or `article`, and a logical `h1`–`h3` outline. Use `table` for comparable facts and `dl` for term–value pairs.
- Name the buyer's job in language they search for. Place it naturally in title, main heading, opening answer, and relevant link text.
- Fetch served public HTML for the landing and a secondary route. Check the initial body and metadata, the final canonical host, share image response, and meaningful status or robots behavior.

### AEO · answer the buying question

- Put a self-contained answer of roughly 40–60 words under each primary, genuine buyer question. Use an exact figure or limit only when you can support it.
- Write FAQ questions in terms buyers use. Use visible, accessible sections or accordions. For a Contract disclosure, toggle component state from a labeled button with `aria-expanded`.
- Use scannable comparison tables for choices. Follow each answer with the real action, evidence, or docs that would resolve the reader's next question.

### GEO · publish factual entity information

- State the product's name, category, audience, pricing or availability, and supported differentiators in visible content. Keep naming and links consistent across the homepage, docs, and product.
- Use truthful site-wide `Organization` JSON-LD for the publisher and `SoftwareApplication` for the app. Use `FAQPage` only when the visible Q&A matches on the documents carrying it. Manifest scripts reach every document, so keep route-specific FAQ data out of the global manifest.
- An entry in `host.web.head` can hold a JSON object as script `text`. Exact serializes it for the document's head.

```json
{
  "script": {
    "type": "application/ld+json",
    "text": {
      "@context": "https://schema.org",
      "@type": "Organization",
      "name": "Buildroom",
      "url": "https://example.com/"
    }
  }
}
```

- Check the resulting JSON and its correspondence with visible content. Omit invented reviews, prices, affiliations, and claims of prominent search placement. [Google structured data guidelines](https://developers.google.com/search/docs/appearance/structured-data/sd-policies)

## Check that the design works as one journey

- Start as a new user and name the first useful result without reading an internal brief.
- Run one return visit and verify the product remembers what it promises, including sign-in state when enabled.
- Read the public message and then use the workspace. Verify that the promised result can be produced by the visible primary action.
- Follow the developer quickstart with a clean client or terminal when present. Verify the copyable command and the expected output.
- Check that acquisition, sign-in, and plan or entitlement decisions lead back to the original task.
- Review the primary screen with a long name, a realistic quantity of data, and an error. Make the next action remain obvious in each.

Recheck the brief's first useful path with [disposabl-visual-qa](../disposabl-visual-qa/SKILL.md).
