# Calling with Twilio in LeadCallient

LeadCallient can place your calls through **your own Twilio account**, straight from the browser. Your agents need no phone app and no Zoom Phone licence. Twilio bills you directly for your numbers and minutes. Setup takes about 20–30 minutes.

Menu names in Twilio change from time to time. If a label below doesn't match exactly, use the closest one.

## Before you start
- A Twilio account, and a person who can sign in to it as **Owner or Administrator**.
- A **paid** (upgraded) account. A Twilio trial account can only call numbers you have verified in Twilio, and plays a trial message first.
- A **headset** and an up-to-date Chrome, Edge, Firefox or Safari for each agent.

---

## Part 1 — In Twilio (≈15 min)
1. Sign in at **https://console.twilio.com**.
2. Open **Phone Numbers → Manage → Buy a number** and buy at least one number with **Voice**. This is the number people will see when you call. Some countries ask for an address or ID first.
3. Open **Voice → Settings → Geo permissions** and tick only the countries you call. Calls to any other country will fail.
4. Check your **balance**, and turn on automatic top-up if you don't want calls to stop when it runs out.
5. On the console's first page, find **Account Info**. You need the **Account SID** and the **Auth Token** for the next part.

**You are done when:** you have a voice number, your countries are ticked, and you can see both values.

## Part 2 — In LeadCallient (≈5 min)
1. Sign in as an admin or operations manager and open **Settings → Twilio**.
2. Paste the **Account SID** and **Auth Token**, then click **Save and verify**. LeadCallient checks them, finds your numbers and creates the key the browser phone needs.
3. Choose your **default caller ID** and save it.
4. Under **Which phone your team uses**, choose **Twilio** and save. Do this when nobody is on a call.
5. Ask everyone who is signed in to **reload the page**.

Please don't send the Auth Token by email or chat. Enter it yourself on that page. It is stored encrypted and is never shown again.

**You are done when:** the page shows **Connected**, and Twilio is marked **in use**.

## Part 3 — Campaigns
- **Caller ID:** a campaign can have its own caller ID. It must be one of your Twilio numbers, or calls on that campaign won't start.
- **Recording:** calls are recorded only on campaigns where recording is switched on. Many places require you to tell people they are being recorded, so check the rules where you call and put it in your opening script.

## Part 4 — Agent test (each agent, ≈5 min)
1. Open **Dial workspace** and check that the phone bar at the bottom right says **Ready**.
2. Click **Call** on a test lead with your own number. The first time, the browser asks for the microphone: choose **Allow**.
3. Answer your phone and check that you can hear each other. Try **mute** and **hang up**.
4. Choose an **outcome** and click **Save & next**.

## If something goes wrong
| What you see | What to do |
| --- | --- |
| "Your microphone is blocked" | Click the icon beside the web address, allow the microphone, then press Try again. |
| "…is not one of your Twilio numbers" | Pick another caller ID on the campaign, or press **Verify and sync numbers** in Settings → Twilio. |
| "Twilio could not start the call" | Check your Twilio balance and that the account is active. |
| "The call could not be connected" | Check the country is ticked in Geo permissions, and that the number is right. |
| You changed the Auth Token in Twilio | Open Settings → Twilio → **Enter a new Auth Token**. Calls can't start until you do. |

## Not included yet
Incoming calls, call transfer and voicemail. If someone calls your Twilio number back, LeadCallient does not ring. You can set a forwarding number for it in Twilio.

To stop using Twilio, choose **Zoom Phone** on the same page, or click **Disconnect**.
