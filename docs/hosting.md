# Host the live EventProof demo on Oracle Cloud

For a single free service without an Oracle account, follow the [Render guide](render.md). This page covers the optional persistent VM installation.

[Open the browser sandbox](https://ayushkumar-fsd.github.io/EventProof/) · [Source](../README.md) · [Review the latest checks](https://github.com/AyushKumar-FSD/EventProof/actions)

Recruiters need only a browser. They can compare both receivers, replay webhooks, inspect signed HTTP delivery outcomes and download reports. The two receivers run inside the Node container on loopback. No money moves. PostgreSQL, the workers and the API have no published ports. Caddy owns ports 80 and 443.

## 1. Check the cost boundary before signing up

**Stop before entering a card if you cannot accept a temporary hold.** [Oracle's FAQ](https://www.oracle.com/cloud/free/faq/) says it can check card validity periodically and the bank typically releases a hold in three to five days. Oracle describes this as an authorization, not a purchase. A bank may still reduce the available balance. Check your bank's terms. No one can promise that signup will leave the available balance unchanged. The [browser sandbox](https://ayushkumar-fsd.github.io/EventProof/) needs no card.

1. Open [Oracle Free Tier](https://www.oracle.com/cloud/free/) and choose **Start for free**. Use your own country, name and email. Verify the email privately. Use a unique password.
2. Choose an individual account and a home region near your audience. The home region is permanent. Check A1 availability where possible. Complete identity verification and MFA directly with Oracle. Keep recovery codes, card details, private keys and one-time codes private.
3. Confirm that the console identifies your account as Free Tier. Stay on the **unupgraded** account. Decline Pay As You Go, paid support and upgrades. Trial credits expire. Do not count a credit offset as free hosting.
4. Compare the current [Always Free limits](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) with existing usage in the whole tenancy before provisioning. At this writing the A1 allowance is 1,500 OCPU-hours and 9,000 GB-hours per month, plus 200 GB of combined block and boot storage and 10 TB monthly outbound transfer. Plan for one VM. Stop if the allowance changes, an item requires credits, an estimate is positive or the console cannot confirm eligibility. No deployment script has Oracle credentials or provisions resources.

## 2. Create one Always Free VM

Follow [Oracle's Linux instance tutorial](https://docs.oracle.com/en-us/iaas/Content/Compute/tutorials/first-linux-instance/overview.htm) with these choices. The console labels can change.

| Setting | Selection |
| --- | --- |
| Location | Home region, **Compute → Instances → Create instance** |
| Name | `eventproof` |
| Image | Canonical Ubuntu 24.04 ARM64 with the Always Free label, standard image without paid add-ons |
| Shape | `VM.Standard.A1.Flex`, **1 OCPU and 6 GB RAM** |
| Boot volume | One default approximately 50 GB boot volume, standard included performance |
| Networking | One public subnet with an internet gateway and one ephemeral public IPv4 address |
| Extras | No separate database service, NAT gateway, paid DNS, load balancer, reserved capacity, extra disks or add-ons |

Even a 31-day month uses only 744 OCPU-hours and 4,464 GB-hours for this single VM. If A1 has no capacity, try a different availability domain in the same home region or wait. Do not select a paid shape.

1. Generate an SSH key in Windows PowerShell. Choose a passphrase and keep the private file outside the repository. If this filename exists, use a new name.

   ```powershell
   ssh-keygen -t ed25519 -f "$HOME\.ssh\eventproof_oci"
   Get-Content "$HOME\.ssh\eventproof_oci.pub"
   ```

2. Paste only the public line ending in your key comment into Oracle's **Add SSH keys** field. Review the entire configuration and cost summary. Proceed only if the free allocation covers every item with no payment or trial credit required.
3. Under **Networking → Virtual cloud networks → your VCN → subnet → security lists**, review all applicable lists and security groups. Restrict SSH TCP 22 to your own public IP with `/32`. Remove any broader SSH allow rule for this dedicated subnet. Allow inbound TCP 80 and 443 from `0.0.0.0/0`. Keep 3000 and 5432 private. Use a dedicated VCN so changes do not affect other workloads. Keep the host firewall and Oracle metadata protection rules intact.
4. Wait for **Running**. Copy the public IPv4 address. Register one available free hostname at [DuckDNS](https://www.duckdns.org/) or use a hostname you already control at no extra charge. Set its A record to that public IPv4. Avoid a stale AAAA record. Keep the DuckDNS token private. There is no domain purchase.
5. In PowerShell, replace the two example values with yours. Check that DNS returns your VM's public IP. Verify the SSH host fingerprint through the instance console before accepting it.

   ```powershell
   Resolve-DnsName yourname.duckdns.org -Type A
   ssh -i "$HOME\.ssh\eventproof_oci" ubuntu@YOUR_VM_IP
   ```

## 3. Start the verified version

In the Ubuntu SSH shell, run the following commands one line at a time. Replace the hostname. The scripts expect the default `ubuntu` user on a dedicated Ubuntu 24.04 instance with sudo access.

```bash
sudo apt-get update
sudo apt-get install -y git
git clone https://github.com/AyushKumar-FSD/EventProof.git
cd EventProof
bash deploy/setup.sh yourname.duckdns.org
sudo docker compose -f compose.hosted.yaml ps
```

[Setup](../deploy/setup.sh) installs Ubuntu's Docker and Compose packages, generates a local random database password in a private `.env` and invokes [the updater](../deploy/update.sh). Keep that file out of Git and chat. Launch requires the current main revision to match the marker published by successful Actions checks. A mismatch can occur while CI runs or a Pages cache refreshes. Wait and run `bash deploy/update.sh --initial` again. The hosted stack starts empty. Private SQLite history and private sandbox URLs are never uploaded.

Check for one healthy app, one healthy database, two running workers and Caddy. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https) requires working DNS and inbound port access. The VM uses public certificates. CI uses an isolated test CA. Never set `TLS_MODE` on the public VM.

## 4. Verify from a second network

1. Open `https://yourname.duckdns.org/healthz`. Expect `status` equal to `ok`, `mode` equal to `hosted` and the current Git revision.
2. Visit `https://yourname.duckdns.org/#guide` in a private window. Click **Compare backends**. Check for two orders versus one. Refresh and confirm the report remains. A different browser profile should start empty.
3. Run **Endpoint outage** against the corrected backend. Recover the dead letter. Download the report and compare the original failure with the recovery. Queue a **Background job** and open its result.
4. To measure this deployment from a machine with Node 22, run the command below from the repository. Only target your own hosted EventProof instance. The check uses two new guest sessions and built-in receivers. It never sends to a custom target.

   ```powershell
   $env:RESULT_FILE = 'data/oracle-results.json'
   npm run verify:hosted -- https://yourname.duckdns.org
   ```

The check validates the certificate, runs three pairs of concurrent tests, verifies isolation and recovery, and checks two queued jobs. It prints actual measurements. The local benchmark in this repository does not establish Oracle performance.

## 5. Enable automatic updates and link the demo

Only enable this on a deployment checkout you control. People with write access to main can change what runs on the VM. Protect GitHub with MFA and review changes before merging.

```bash
sudo install -m 644 deploy/eventproof-update.service deploy/eventproof-update.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now eventproof-update.timer
systemctl list-timers eventproof-update.timer
```

The timer checks the public Actions release marker every three minutes. It fast-forwards only when the marker and the repository's current main commit agree. No private SSH key goes into GitHub and no CI runner needs inbound SSH. The deployment checkout should contain no local edits. The single API container can restart during updates.

1. After external verification, go to [GitHub Actions variables](https://github.com/AyushKumar-FSD/EventProof/settings/variables/actions) and add a **repository variable** named `EVENTPROOF_LIVE_URL` with the verified HTTPS origin and no trailing slash. This value is public. Never put a secret in it.
2. Run [EventProof checks](https://github.com/AyushKumar-FSD/EventProof/actions/workflows/checks.yml) manually on main. Review the ARM Docker test, Pages publication, then the Oracle rollout check and its benchmark summary. The browser demo now links to the live instance. Keep the repo public and use [standard GitHub runners](https://docs.github.com/en/billing/concepts/product-billing/github-actions).
3. Use `https://yourname.duckdns.org/#guide` as the recruiter link and the [Pages demo](https://ayushkumar-fsd.github.io/EventProof/) as a fallback. Check both before interviews. To remove the live link, delete the variable and rerun the workflow.

## Guardrails and optional external receiver

The default needs no external sandbox. The public app creates a random HttpOnly, Secure, SameSite guest cookie on `GET /`. Send it and the exact HTTPS Origin on POST. A session lasts two hours, with deletion after a five-minute grace period on the next cleanup sweep. Tabs in one browser profile share the session. Each session can use up to 60 runs, jobs and replays combined, two pending jobs, and four live tabs. Comparisons use two runs. Each hosted workload allows at most 20 payments, four parallel transactions, four copies, 1,500 ms of delay and 500 ms base backoff. The app caps requests per IP and concurrent submissions globally. Limits are for a small demonstration. Heavy load testing belongs on a private installation.

Only the operator can configure one dedicated, authorized external HTTPS test receiver. Anyone with a guest session can then select it, so leave it disabled unless that public use is intentional and free. Never point it at production. The public form cannot supply a URL. No credentials or personal data belong in a path.

1. Follow the [receipt contract](integration.md). On the VM, privately set `SANDBOX_URL`, `SANDBOX_IPV4`, `SANDBOX_SECRET` and optionally `SANDBOX_VERIFY_URL` in `.env`. Use a dedicated random test key shared with the receiver, an exact DNS name and a vetted public IPv4 address. Only HTTPS port 443 is supported.
2. In the project directory on the VM, compute the public consent digest. The command prints only the digest.

   ```bash
   sudo docker compose -f compose.hosted.yaml run --rm --no-deps app node --input-type=module -e '
     import {endpoint} from "./dist/server/webhook.js"
     import {sandboxPolicy} from "./dist/server/sandbox.js"
     const e=process.env
     console.log(sandboxPolicy(endpoint(e.SANDBOX_URL,e.SANDBOX_SECRET,e.SANDBOX_VERIFY_URL),e.SANDBOX_IPV4).proof)'
   ```

3. Have the receiver owner serve that hex string alone with HTTP 200 at `/.well-known/eventproof` on the receiver's HTTPS origin. Apply configuration with `bash deploy/update.sh --initial`. Every custom POST, including replays and lookups, requires the proof via the pinned IP with TLS hostname validation. Redirects are never followed. The proof binds the secret, allowed paths and address. Remove the proof to revoke consent. A custom run allows one payment and up to two retries. The application caps external operations at 30 per minute. Their latency includes the proof request.

## Troubleshooting and shutdown

- Inspect `sudo docker compose -f compose.hosted.yaml logs --tail 60 app worker caddy` and `journalctl -u eventproof-update.service -n 50`. Never publish secrets or a full Compose configuration dump. For certificate trouble, check DNS and both network and host firewall rules. Keep certificate validation enabled.
- Use **Billing & Cost Management → Cost Analysis** and the Free Tier dashboard to check usage. Do not upgrade. Oracle can reclaim idle compute and offers no Free Tier uptime guarantee. If the public IP changes, update DNS. Remove stale DNS and GitHub links promptly if the VM is released.
- To pause, disable the timer with `sudo systemctl disable --now eventproof-update.timer` if enabled and run `sudo docker compose -f compose.hosted.yaml down`. Named volumes remain. Restart with `bash deploy/update.sh --initial`. Keep the same password for the existing database.
- To retire the environment, export what you need first. Remove the live link and DNS record, terminate the dedicated VM in OCI and delete its boot volume only when you intend to discard the database. Review remaining resources in the console. Stopping a container does not release Oracle resources.
