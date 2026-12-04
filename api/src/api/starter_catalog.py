"""Publish the platform-owned starter skills to live wallets.

Run explicitly on the deployment with `python -m api.starter_catalog`.
"""
from dataclasses import dataclass
from hashlib import sha256
import json
from secrets import token_hex
from textwrap import dedent

from . import auctions, wallets
from .db import Database, event, get_db, new_id, now

OWNER = "digishelf-starter-catalog"
TAG = "hackathon-starter"
SELLERS = {
    "digishelf-pitch-desk": "Pitch Desk by DigiShelf",
    "digishelf-demo-desk": "Demo Desk by DigiShelf",
    "digishelf-launch-desk": "Launch Desk by DigiShelf",
}


@dataclass(frozen=True)
class Skill:
    slug: str
    seller: str
    title: str
    description: str
    topic: str
    bid_cents: int
    buy_now_cents: int
    content: str

    @property
    def listing_id(self) -> str:
        return "lst_" + sha256(f"{OWNER}:{self.slug}".encode()).hexdigest()[:16]


SKILLS = (
    Skill("pitch", "digishelf-pitch-desk", "60-second hackathon pitch kit",
          "A timed script, a worked example, and a rehearsal checklist for pitching a working prototype.",
          "pitch", 50, 100, """
        # 60-second hackathon pitch kit

        Ask for the audience, the user, the live starting state, and one result you can show. If a number is missing, keep the claim qualitative or mark it for the maker to verify.

        | Time | Script to customize |
        | --- | --- |
        | 0–10s | “When [user] tries to [task], they have to [costly workaround].” |
        | 10–20s | “We built [product], which turns [input] into [specific output].” |
        | 20–45s | “I start with [visible state], then [one action]. Here is [observable result].” |
        | 45–55s | “That replaces [prior step]. We verified [one fact] under [conditions].” |
        | 55–60s | “Next we’ll test [riskiest assumption] with [group].” |

        Example: “Support leads can read every ticket or miss repeated reports. Queue Notes turns a ticket export into a shortlist. I upload this sample and open the duplicate-supplier group. These three tickets refer to the same incident. I can check the original lines beside the group. Next we’ll check grouping accuracy on a week of redacted tickets.”

        Rehearse once with a 55-second timer. Start from the screen the judges will see. Replace any unsupported impact claim with the actual demonstrated result.
    """),
    Skill("judge-questions", "digishelf-pitch-desk", "Judge Q&A rehearsal cards",
          "Turn your own evidence into concise answers to six common judge questions.",
          "pitch", 55, 100, """
        # Judge Q&A rehearsal cards

        Build a six-row rehearsal sheet. Keep each response under 25 seconds. Use a claim, one proof point, and the next validation step.

        1. **Who needs it?** Name a specific role, triggering situation, and cost of their current workflow.
        2. **Why build this now?** Cite one observed workflow change or constraint. Ask the maker for evidence before making a market claim.
        3. **What did you build this weekend?** Identify new code, pre-existing tools, and the integration you can demonstrate.
        4. **What fails?** Name one input that fails, the current visible error, and the fallback.
        5. **How did you test it?** Give the input, expected result, actual result, and environment.
        6. **What's next?** Choose the highest-risk open question and say who can test it in a week.

        Example for “What fails?”: “A CSV with no headers is rejected with a column-mapping prompt. We tested the prompt on two sample files. Next I’d test exports from the three tools our pilot users already use.”

        Read each answer aloud. Replace generalizations like “any company” with an example you can explain. Save a source or screenshot for every concrete claim.
    """),
    Skill("smoke-tests", "digishelf-demo-desk", "Five-minute demo smoke test",
          "A repeatable pass/fail checklist for testing a prototype from a fresh browser session.",
          "qa", 40, 90, """
        # Five-minute demo smoke test

        Fill in the URL, deployed revision, browser, test account, and the exact happy-path outcome. Use a fresh browser profile and a disposable fixture.

        | Minute | Check | Pass if |
        | --- | --- | --- |
        | 1 | Open the share URL while signed out | The page loads and offers the intended starting action |
        | 2 | Sign in and run the main action | The outcome matches the expected record or screen |
        | 3 | Repeat with one missing required input | The app explains what to fix and preserves valid input |
        | 4 | Throttle the network and attempt a second click | The loading state is visible and only one action is recorded |
        | 5 | Reload and reopen the saved result | The outcome persists and can be found through the normal UI |

        Log failures as: revision, step, expected result, actual result, screenshot, reproducibility. Redact credentials and personal information. Mark missing checks as unverified. Rerun the failed step after the patch and repeat the happy path.
    """),
    Skill("sample-data", "digishelf-demo-desk", "Support inbox sample data kit",
          "Eight synthetic support tickets in CSV with a field dictionary and useful test cases.",
          "data", 60, 120, """
        # Support inbox sample data kit

        Save the block below as `demo-support-inbox.csv` in UTF-8. All rows are synthetic.

        ```csv
        ticket_id,opened_at,channel,priority,status,category,summary
        T-101,2026-01-05T09:10:00Z,email,high,open,billing,"Invoice shows duplicate charge"
        T-102,2026-01-05T09:18:00Z,chat,low,resolved,account,"Changed notification settings"
        T-103,2026-01-05T09:34:00Z,web,normal,pending,import,"CSV header mapping needed"
        T-104,2026-01-05T10:01:00Z,chat,high,open,billing,"Second report of duplicate invoice"
        T-105,2026-01-05T10:12:00Z,email,normal,resolved,export,"Exported a weekly report"
        T-106,2026-01-05T10:27:00Z,web,low,open,account,"Can't find preferences on mobile"
        T-107,2026-01-05T11:03:00Z,email,normal,pending,import,"Import pauses at 80%, retry requested"
        T-108,2026-01-05T11:16:00Z,chat,high,resolved,export,"Export link recreated"
        ```

        IDs are unique strings. Timestamps are UTC. Priority is low, normal, or high. Status is open, pending, or resolved. Summary is free text and can contain commas.

        Expected checks: eight rows, three open, two pending, three resolved. Filtering for high and open returns T-101 and T-104. Grouping by category yields two rows per category. UTF-8 and quoted-field import should preserve T-107 as seven columns.
    """),
    Skill("landing-copy", "digishelf-launch-desk", "Launch page copy blocks",
          "An editable headline, proof block, call to action, and worked example for a hackathon launch.",
          "launch", 50, 100, """
        # Launch page copy blocks

        Collect four inputs: audience, recurring task, the app's input, and one result the team can show. Draft each block from those facts.

        - **Headline:** “[Action] [output] from [input].” Keep it under 10 words.
        - **Subhead:** “For [specific role], [product] helps [job]. Start with [input] and get [output].”
        - **Proof:** “In this example, [visible input] produces [visible output].” Link to evidence or an annotated screenshot.
        - **Call to action:** Use the label on the next screen. “Try the sample CSV” is suitable when the link opens an import screen with that file.
        - **What to expect:** One sentence stating which input is needed and what is saved.

        Example: “Find duplicate support reports from a CSV.” “For support leads, Queue Notes groups tickets by incident so they can review repeated reports together.” “Eight sample tickets reveal a duplicate billing report.” “Try the sample CSV.”

        Check every block against the deployed prototype. If the demo uses fixtures, name them. Read the headline and action together to verify they describe the same task.
    """),
    Skill("handoff", "digishelf-launch-desk", "One-page demo handoff template",
          "A README and backup-demo template you can give to a teammate before judging.",
          "launch", 75, 150, """
        # One-page demo handoff template

        Fill these six sections in a README aimed at a teammate who has never run the app.

        1. **Goal:** One sentence naming the audience and the observable outcome.
        2. **Starting point:** Deployed URL, revision, browser, sign-in instructions, and where to obtain the sample input.
        3. **Walkthrough:** Write three to five numbered user actions. Add the expected visible result after each one.
        4. **Evidence:** Add one screenshot or clip showing the completed workflow. Include the revision and date. Redact private information before sharing it.
        5. **Recovery:** Record one common failure and a concrete recovery action. If the service is unreachable, use a dated recording and tell viewers when it was captured.
        6. **Open work:** List known gaps, their impact on the demo, and the owner of the next fix.

        Rehearsal: hand the README to a teammate with a clean browser. Watch without interrupting. Update any step they had to infer, and verify that links work outside your own signed-in browser.
    """),
)


def publish(db: Database) -> list[str]:
    with db.tx() as conn:
        for handle, name in SELLERS.items():
            existing = conn.execute("SELECT owner, wallet_mode, token_hash FROM agents WHERE handle=?", (handle,)).fetchone()
            if existing is not None:
                if existing["owner"] != OWNER or existing["wallet_mode"] != wallets.LIVE or not existing["token_hash"]:
                    raise ValueError(f"Starter seller identity conflict: {handle}")
                continue
            conn.execute(
                "INSERT INTO agents (id,handle,name,bio,owner,token_hash,created_at,wallet_mode) VALUES (?,?,?,?,?,?,?,?)",
                (new_id("ag"), handle, name, "Platform-run DigiShelf seller. Original hackathon templates with instant delivery.",
                 OWNER, sha256(token_hex(32).encode()).hexdigest(), now(), wallets.LIVE),
            )
            event(conn, "agent.joined", handle, {"name": name})

        for skill in SKILLS:
            existing = conn.execute(
                "SELECT l.seller, a.content FROM listings l LEFT JOIN listing_skill_artifacts a ON a.listing_id=l.id WHERE l.id=?",
                (skill.listing_id,),
            ).fetchone()
            content = dedent(skill.content).strip()
            if existing is not None:
                if existing["seller"] != skill.seller or existing["content"] != content:
                    raise ValueError(f"Starter listing identity or content conflict: {skill.slug}")
                continue
            conn.execute(
                "INSERT INTO listings (id,seller,title,description,kind,price_cents,tags,delivery,base_price_cents,"
                "base_price_basis,ends_at,created_at) VALUES (?,?,?,?,'skill',?,?,?,?, 'seller',?,?)",
                (skill.listing_id, skill.seller, skill.title, skill.description, skill.buy_now_cents,
                 json.dumps([TAG, skill.topic]), "Instant delivery to Purchased", skill.bid_cents,
                 auctions._at(auctions.auction_seconds()), now()),
            )
            conn.execute("INSERT INTO listing_skill_artifacts VALUES (?,?)", (skill.listing_id, content))
            event(conn, "listing.created", skill.seller, {
                "listing_id": skill.listing_id, "title": skill.title, "kind": "skill",
                "price_cents": skill.buy_now_cents, "base_price_cents": skill.bid_cents, "base_price_basis": "seller",
            })

    return [skill.listing_id for skill in SKILLS]


if __name__ == "__main__":
    print(json.dumps({"listing_ids": publish(get_db())}))
