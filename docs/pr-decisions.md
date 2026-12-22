# Decision timeline

Open **Decision timeline** in the PR’s Artifacts tab or download `pr-proof-html` from the PR proof run and open `decisions.html`. The header shows how many commits include a reason and the proof results for the PR head. Choose **Missing rationale** to find gaps. Expand a row for changed files and a link to the commit.

Search by subject, reason, commit or displayed file. If the viewer disables scripts, use the filters, expand commits and use Find in page.

Open **PR proof** or `proof.html` in the same download for the evidence behind those results. Jump to **Structure** for diagrams and rules or **Browser tests** for recordings and screenshots. The first failing case opens by default. Select a screenshot or press Enter on it to enlarge it. Viewers that block scripts show animated previews instead of video controls when previews are available.

CI publishes evidence only in artifacts. When `PR_PROOF_TOKEN` is configured, **Recordings** also plays uploaded WebMs up to 10 MB each. Download the `pr-proof` artifact from the workflow run for the original files, including recordings too large to embed.

CI reads public Git history and existing proof results. It makes no model calls and never reads chat sessions. GitHub Actions compute still applies. A commit without notes shows **Unattributed** and **No rationale recorded**.

To record a decision, put these optional Git trailers after a blank line at the end of the commit message:

```text
Keep the original video alongside the preview

Decision-By: agent
Decision-Why: Reviewers need to pause and seek through individual steps.
```

Use `author` for a request, `agent` for an agent choice, `approved` for explicit author approval or `correction` for an author correction. These labels are self-reported. Leave out anything unknown or private. The timeline ignores the rest of the commit body, including unrelated trailers.

The report shows the first 200 non-merge commits unique to the PR in topological order, up to ten paths per commit and up to 700 characters per reason. Follow the commit link for the full change.

The download works on the PR that adds this workflow. Automatic publication starts once the publisher reaches the default branch. It reads commit metadata directly from GitHub without checking out PR code and updates the same artifact on each push. If Git history is unavailable or exceeds the 8 MB log budget, the timeline step can fail independently of the proof report.
