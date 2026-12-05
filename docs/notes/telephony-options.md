# Telephony options for ClinicDesk (India)

*Researched 2026-12-05. Prices change and sources disagree, so check each provider's live pricing page before paying.*

## My situation

- Individual, no company yet (no Udyam/GST/CIN).
- Goal 1: a **demo** to pitch clinics. Goal 2: a **real clinic pilot** after the website is live.
- Budget: ₹0 to start, then up to about ₹2,000/month.
- Languages: Gujarati, Hindi, English (Sarvam handles these).

**Key fact:** Indian +91 numbers need KYC. For me the blocker is finding a provider that accepts **individual KYC** (PAN/Aadhaar/DigiLocker), not the price.

## The 3 options

| | Option | Cost | Individual OK? | Best for |
|---|---|---|---|---|
| **A** | **No number yet**: demo in the browser (our echo bot) | ₹0 | ✅ | Demo and pitching **now** |
| **B** | **Indian low-cost providers**: VoiceLink, Edesy, Vobiz | ~₹0.42–0.65/min + ~₹500/month per number | VoiceLink and Edesy claim individual eKYC; Vobiz unclear | Real phone calls for a demo |
| **C** | **Startup credits**: Plivo (~₹1,000 free), Exotel (~₹6,000 free) | ₹0 at first | Plivo maybe; Exotel needs a startup, and streaming costs extra | Free trial minutes |

**Plan:** A now → B or C before the pilot (whichever accepts my KYC) → for a paying client, use **the client's business KYC** so their company owns the number.

## Prices found

| Provider | Call rate | Number | Audio streaming (needed for our bot) | Notes |
|---|---|---|---|---|
| **Plivo** | ~₹0.38/min in and out (30 s pulses); WebRTC ₹0.25/min | ~₹200/month | Listed as included | Pay-as-you-go. One blog says ₹0.60/min + ₹250 number, so check the official page. |
| **Exotel** | Not published for AI voicebots | In packs | Separate product ("AgentStream"), price on request | Prepaid packs: Dabbler ₹9,999 (5–6 months), Believer ₹19,999, Influencer ₹49,499 (11 months), +18% GST. 7-day trial, 500 credits. |
| **Vobiz** | ~₹0.42–0.45/min; WebSocket streaming ~₹0.65/min | ₹500–1,000/month | Yes | Indian, built for AI calling, quick online KYC (PAN/GST/CIN/DigiLocker). Unclear for individuals. |
| **VoiceLink** | Metered (rate not found) | n/a | SIP + WebSocket | Claims DigiLocker eKYC for individuals, setup in minutes. |
| **Edesy** | n/a | n/a | AI agent routing | KYC with PAN + Aadhaar, about 24 h. |

Example test month on Plivo: 1 number ₹200 + 300 minutes × ₹0.38 ≈ **₹314** (plus Sarvam costs).

⚠️ Avoid "instant +91, no KYC" sellers: grey market and risky.

## Plivo vs Exotel

**Plivo**
- ✅ Public prices, no upfront pack, streaming included, developer docs for voice AI
- ❌ US company: Indian KYC and support may be slower

**Exotel**
- ✅ Indian company, strong local support and compliance, common with Indian businesses
- ❌ ₹10k+ upfront pack, streaming is a separate sales deal, prices not public

## How the code stays provider-independent

Telephony goes behind an interface, the same rule as STT/TTS/LLM:

```
TelephonyAdapter (interface)
  ├─ BrowserAdapter   ← now (Option A)
  ├─ PlivoAdapter     ← maybe for testing
  ├─ VobizAdapter / ExotelAdapter … ← maybe for clients
CallSession talks only to the interface.
```

Each adapter does only 4 things:
1. Parse incoming events (start / media / stop)
2. Decode audio (base64 → μ-law → PCM16 16 kHz)
3. Send bot audio back
4. Send `clear` on barge-in

Switching provider = writing **1 new file**.

## Checklist for choosing a provider (for a client)

1. Two-way **audio streaming** on **Indian numbers**?
2. Audio format: μ-law 8 kHz or PCM16? (PCM16 = less conversion)
3. **Total ₹/min** (call + streaming) at the client's volume
4. Number rent per month + any upfront pack
5. KYC: individual allowed? which documents? how long?
6. Latency: media servers in India?
7. Support: local team, response time, uptime SLA
8. Extras: call recording, transfer to a human, DLT/SMS

## Next actions

- [ ] Ask VoiceLink and Edesy: "Can an individual do KYC? What is the ₹/min with WebSocket streaming?"
- [ ] Sign up for Plivo startup credits (check if individual KYC works)
- [ ] Get a Sarvam API key

## Sources

- Plivo: [India voice pricing](https://www.plivo.com/voice/pricing/in/) · [SIP trunking India](https://www.plivo.com/sip-trunking/pricing/in/) · [Startup credits](https://www.plivo.com/startups/) · [Pricing](https://www.plivo.com/pricing/) · [Pipecat telephony](https://www.plivo.com/pipecat/) · [AI agent cost at scale](https://www.plivo.com/blog/ai-voice-agent-cost-at-scale/)
- Plivo (third-party): [Dograh](https://www.dograh.com/hub/blogs/plivo-pricing) · [Hokai](https://hokai.io/hub/tools/plivo) · [india-ai-calling-prices (GitHub)](https://github.com/MiraiMinds/india-ai-calling-prices)
- Exotel: [CloudTalk guide](https://www.cloudtalk.io/blog/exotel-pricing/) · [Convo360](https://convo360.ai/blog/exotel-pricing-india-ai-voice-calls/) · [Acefone comparison](https://www.acefone.com/blog/acefone-vs-myoperator-vs-exotel/) · [Capterra](https://www.capterra.com/p/233144/Exotel/) · [SoftwareSuggest](https://www.softwaresuggest.com/exotel) · [Exotel blog](https://exotel.com/blog/build-your-first-ai-voice-bot-in-minutes/) · [Sourcey](https://sourcey.com/c/exotel) · [TalkEasy](https://talk.groweasy.ai/feed/best/exotel-alternatives-india)
- Vobiz: [Twilio alternatives India](https://www.vobiz.ai/resources/blogs/buyers-guide/best-twilio-alternatives-india/) · [SIP vs WebSockets](https://docs.vobiz.ai/concepts/sip-vs-websockets) · [Vobiz vs Twilio](https://www.vobiz.ai/docs/compare/vobiz-vs-twilio) · [IndiaHood](https://www.indiahood.com/vobiz-secures-1-million-to-develop-ai-voice-calling-platform-in-india/) · [thinnest.ai](https://thinnest.ai/blog/indian-phone-numbers-voice-ai-agents-vobiz-thinnestai)
- Comparisons: [AutoInterviewAI SIP guide](https://www.autointerviewai.com/blog/sip-providers-for-ai-calling-complete-guide-2026) · [Plivo vs Vobiz](https://www.autointerviewai.com/blog/plivo-vs-vobiz-sip-provider-india-ai-calling-2026) · [Frejun](https://frejun.com/teler-blog/voice-api-provider-india/)
- Others: [VoiceLink](https://voicelink.co.in/) · [VoiceLink vs Vobiz](https://voicelink.co.in/2026/09/28/looking-for-a-vobiz-alternative-how-voicelink-compares/) · [Edesy phone numbers](https://edesy.in/ai-voice-agent/features/phone-numbers) · [Edesy virtual number](https://edesy.in/virtual-phone-number) · [Edesy Vobiz](https://edesy.in/ai-voice-agent/providers/vobiz) · [TryVox](https://tryvox.io/) · [TryVox numbers](https://www.tryvox.io/products/phone-numbers/) · [EchoLeads](https://echoleads.ai/blog/virtual-number-india) · [Tabbly](https://www.tabbly.io/blogs/set-up-ai-voice-agents-indian-phone-numbers-guide) · [DEV: +91 for voice agents](https://dev.to/animesh_gupta_705a19fc6f8/how-to-give-your-livekit-vapi-or-retell-voice-agent-a-real-indian-91-phone-number-am6) · [DEV: programmable Indian number](https://dev.to/animesh_gupta_705a19fc6f8/a-real-indian-business-phone-number-you-can-program-5heg)
