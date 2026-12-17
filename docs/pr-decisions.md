# Decision timeline

Open **Decision timeline** in the PR’s Artifacts tab or download `pr-proof-html` from the PR proof run and open `decisions.html`. Search by subject, reason, commit or displayed file. If the viewer disables scripts, use the filters, expand commits and use Find in page. The proof summary describes the PR head, not individual commits.

CI reads public Git history and existing proof results. It makes no model calls and never reads chat sessions. GitHub Actions compute still applies. A commit without notes shows **Unattributed** and **No rationale recorded**.

To record a decision, put these optional Git trailers after a blank line at the end of the commit message:

```text
Keep the original video alongside the preview

Decision-By: agent
Decision-Why: Reviewers need to pause and seek through individual steps.
```

Use `author` for a request, `agent` for an agent choice, `approved` for explicit author approval or `correction` for an author correction. These labels are self-reported. Leave out anything unknown or private. The timeline ignores the rest of the commit body, including unrelated trailers.

The report shows the first 200 non-merge commits unique to the PR in topological order, up to ten paths per commit and up to 700 characters per reason. Follow the commit link for the full change. The read-only job collects the data. The publisher rebuilds the page from the default branch and updates the same artifact on each push.
