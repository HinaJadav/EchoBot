# Telephony options for ClinicDesk (research, Dec 2026)

> Prices come from provider pages and third-party blogs. Sources disagree, so **check each provider's live pricing page before paying.**

## My situation

- Individual (no company yet): a project first, then pitch to clinics directly.
- Need: a demo first, then a real clinic pilot.
- Budget: ₹0 to about ₹2,000/month.

## Key fact

- Indian +91 numbers need **KYC**.
- The real blocker for an individual is finding a provider that accepts **individual KYC** (PAN / Aadhaar / DigiLocker). Price is secondary.

## Options

| | Option | Cost | Individual KYC? | Best for |
|---|---|---|---|---|
| **A** | **No number**: demo in the browser (our echo bot) | ₹0 | Not needed | Demo + pitching **now** |
| **B** | **Indian low-cost providers**: VoiceLink, Edesy, Vobiz | ~₹0.42–0.65/min + ~₹500/month per number | VoiceLink and Edesy claim individual eKYC; Vobiz unclear | Real calls for a demo |
| **C** | **Startup credits**: Plivo (₹1,000 free), Exotel (₹6,000 free) | ₹0 at first | Plivo maybe; Exotel needs a startup, and streaming costs extra | Free trial minutes |

## Plivo vs Exotel (for later, client stage)

| | Plivo | Exotel |
|---|---|---|
| Billing | Pay-as-you-go | Prepaid packs (₹9,999 / ₹19,999 / ₹49,499 + 18% GST) |
| Call rate | ~₹0.38/min in and out (30-second pulses) | Not published for voicebots |
| Number | ~₹200/month | Included in the pack |
| Audio streaming | Included | Sold separately ("AgentStream"), price on request |
| ✅ | Public prices, developer-friendly, voice-AI examples | Indian company, local support, enterprise-ready |
| ❌ | US company: Indian KYC and support may be slower | Upfront pack, streaming is a separate sales deal |

## Plan

1. **Now:** Option A, a free browser demo.
2. **Before the pilot:** B or C. Check which one accepts individual KYC.
3. **Client launch:** use the **client's business KYC**, so the client owns the number.

## Checklist for choosing a provider

1. Two-way audio streaming on Indian numbers?
2. Audio format: μ-law 8k or PCM16?
3. Total ₹/min (call + streaming) at the expected volume
4. Number rental per month + any upfront pack
5. KYC: documents and time; individual allowed?
6. Media servers in India (latency)?
7. Support: response time, uptime SLA
8. Extras: recording, transfer to a human, SMS/DLT

## Design note

Keep telephony behind an interface, so switching provider = writing one new adapter file.

## Sources

- Plivo: [India voice pricing](https://www.plivo.com/voice/pricing/in/), [SIP pricing India](https://www.plivo.com/sip-trunking/pricing/in/), [Startup credits](https://www.plivo.com/startups/), [Pricing](https://www.plivo.com/pricing/), [Pipecat](https://www.plivo.com/pipecat/), [AI agent cost](https://www.plivo.com/blog/ai-voice-agent-cost-at-scale/)
- Exotel: [CloudTalk guide](https://www.cloudtalk.io/blog/exotel-pricing/), [Convo360](https://convo360.ai/blog/exotel-pricing-india-ai-voice-calls/), [Acefone comparison](https://www.acefone.com/blog/acefone-vs-myoperator-vs-exotel/), [Capterra](https://www.capterra.com/p/233144/Exotel/)
- Vobiz: [Twilio alternatives](https://www.vobiz.ai/resources/blogs/buyers-guide/best-twilio-alternatives-india/), [SIP vs WebSockets](https://docs.vobiz.ai/concepts/sip-vs-websockets), [AutoInterviewAI: Plivo vs Vobiz](https://www.autointerviewai.com/blog/plivo-vs-vobiz-sip-provider-india-ai-calling-2026)
- Others: [VoiceLink](https://voicelink.co.in/), [Edesy](https://edesy.in/ai-voice-agent/features/phone-numbers), [TryVox](https://tryvox.io/), [Dograh: Plivo pricing](https://www.dograh.com/hub/blogs/plivo-pricing), [india-ai-calling-prices (GitHub)](https://github.com/MiraiMinds/india-ai-calling-prices), [Frejun: Voice API providers India](https://frejun.com/teler-blog/voice-api-provider-india/)
