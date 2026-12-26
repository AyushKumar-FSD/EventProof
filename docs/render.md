# Run EventProof on Render Free

[Try the deployed service](https://eventproof-ha8y.onrender.com/#guide) · [Deploy your own copy](https://render.com/deploy?repo=https://github.com/AyushKumar-FSD/EventProof) · [Instant browser fallback](https://ayushkumar-fsd.github.io/EventProof/) · [Deployment files](../render.yaml)

Use this for a recruiter demo with real HTTP delivery and simulated INR payments. A single temporary container runs the dashboard, Node API, PostgreSQL 17 and two queue workers. Visitors need only a browser. No separate managed database, persistent volume, worker service, domain or payment gateway is needed.

## Before deploying

- Use a **Hobby** workspace with **no payment method** and no other workloads relying on its remaining allowances. Review [Render's free service rules](https://render.com/docs/free). Stop if Render requests a card, paid plan, add-on, or a positive price. Do not use trial credits to cover a paid service.
- Render shares 750 free service hours per workspace per month. Idle services sleep after 15 minutes. Waking can take about a minute. Bandwidth and build limits still apply. Without a payment method, hitting limits can suspend services or disable new builds. Avoid automatic keep-alive pings.
- **Export reports before leaving.** Guest sessions expire after two hours at most. A restart, redeploy or sleep clears the entire database, including jobs and history. Reload the page to get a fresh workspace. Keep the Pages link handy for cold starts.

## Create one service

1. [Sign in with GitHub](https://dashboard.render.com/login). If asked to authorize repository access, limit it to EventProof where possible.
2. Open [Deploy to Render](https://render.com/deploy?repo=https://github.com/AyushKumar-FSD/EventProof). Select your free workspace. The [Blueprint](../render.yaml) specifies a single Docker web service in Singapore. Use a unique service name if prompted.
3. Confirm **one web service**, **Free**, and **$0**. Leave payment information blank. Do not add a disk, database, background worker or paid plan. Deploy only when the review matches these conditions.
4. If the Blueprint flow is unavailable, choose **New → Web Service → Public Git Repository** and paste `https://github.com/AyushKumar-FSD/EventProof`. Choose main, Docker, Singapore and Free. Leave the root directory and start command blank. In Advanced, set **Dockerfile Path** to `./deploy/Dockerfile.render`, **Docker Build Context** to `.`, **Health Check Path** to `/healthz` and **Auto-Deploy** to **Off**. Leave environment variables empty. Use this fallback only if the first flow did not create a service.
5. Wait for **Live** and copy the assigned HTTPS URL. Append `/healthz` and check for `status` equal to `ok`, `mode` equal to `hosted` and the current commit revision. The [launcher](../deploy/render.sh) uses the [Render-supplied public URL, Git commit and port](https://render.com/docs/environment-variables).

## Verify the recruiter journey

Open the service URL with `/#guide` appended. Select **Compare backends**. Expect two orders on the faulty side and one on the corrected side. Open the corrected report and export JSON. Run **Endpoint outage** and recover it in the dead letter queue. Queue a background job and verify that its status changes to completed. A fresh private browsing session should have an empty history.

The built-in receivers accept signed HTTP on loopback inside the service. Visitors cannot supply arbitrary URLs. Leave optional external testing disabled unless you control a dedicated free test receiver and understand [the consent procedure](hosting.md#guardrails-and-optional-external-receiver).

For automated verification without local software, first confirm that the running service matches main. Set the [GitHub repository variable](https://github.com/AyushKumar-FSD/EventProof/settings/variables/actions) `EVENTPROOF_LIVE_URL` to the assigned HTTPS origin without a trailing slash, path or secret. Run [EventProof checks](https://github.com/AyushKumar-FSD/EventProof/actions/workflows/checks.yml) on main. The workflow enables the live link on Pages, verifies isolation, replay and workers, then reports measurements in the Actions summary. Only use a URL you own.

## Updates and removal

Automatic builds are off to conserve free build minutes. For a new revision, use **Manual Deploy → Deploy latest commit** in Render after tests pass, then repeat the checks. If the live check is enabled, deploy during the revision wait or rerun the workflow once the deployment is live. To retire the service, export any reports you need, remove the GitHub variable and rerun Pages, then delete only this web service or its dedicated Blueprint from Render.
