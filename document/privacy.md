# Privacy

What a Tyche server knows about people, where it is, how long it stays, and what is missing. We used ISO/IEC 27701, the standard for managing personal data, as a checklist. **This is a self-assessment. Tyche is not certified, and nobody from outside has checked it.**

Whoever runs a server decides why and how it is used, so in the words of the standard and of the GDPR that person or company is the controller. The authors of this code get no data from any server.

## What is kept

| Data | Why | Where | How long |
|---|---|---|---|
| Name and password (scrypt hash) of the one account | Signing in | `.local/<network>-account.json` on the server | Until the file is deleted |
| In [a team](../README.md#a-team): email address, role, password hash, times of invitation and last sign-in | Signing in, and who may do what | Supabase's database | Until an admin removes the person |
| The same email address in Supabase's audit log | Supabase writes it by itself | The table `auth.audit_log_entries`, and the log of Supabase's container | **Stays after the person is removed.** [Turn off the table](deployment.md#a-team). The container's log goes with the container |
| Who is signed in | Sessions | The server's memory | A week at most, or until the server restarts |
| IP addresses that typed a wrong password or a wrong link | Slowing down guesses | The server's memory | Until the next try after an hour, or a restart |
| Who did what: the id of the person, the time and the change. For an address that guessed passwords, the IP address | Telling later what happened | `.local/<network>-activity.jsonl` on the server | The last one to two megabytes. After someone is deleted, their id leads to nobody |
| Two cookies: the session, and a mark that this browser knew the password | Signing in | The browser | A week and a year |
| Profile: name, photo, a line about you, links | Shown in your own dashboard | The browser. It is not sent to the server | Until you delete it. In a team everyone has a profile of their own, also in a shared browser |
| Wallet addresses, payments, limits | The treasury | A public network, and `.local/<network>.json` | **For good.** Nobody can delete anything from a blockchain, and an address can lead to a person |
| Web addresses that the agent paid for | The list of payments | `.local/<network>.json` | Until the file is deleted |

There are no analytics, no advertising and no scripts from other sites. The page may only talk to its own server.

## Who gets data

| Who | What | When |
|---|---|---|
| Supabase, if someone else hosts it | Everything about the team above | With a team |
| [OpenRouter](https://openrouter.ai) and the model behind it | Amounts, totals, and when past transfers left and how they ended. No names, addresses or web addresses | Only with an `OPENROUTER_API_KEY` |
| Circle, and public servers of Stellar and the other chains | Wallet addresses and transfers, which are public anyway, and the server's IP address | Always on testnet |
| [Frankfurter](https://frankfurter.dev) | The server's IP address, for exchange rates | When someone opens the dashboard |
| A web service that the agent pays | The purse's address and the request | When someone asks the agent to buy something |

They can be in other countries. Whoever runs the server has to check whether that is allowed.

## What people can do

- **See their data:** the email address and the role are under **Settings**, the profile under **Profile**.
- **Correct it:** the profile right there. For another email address, an admin removes the person and invites the new address.
- **Be deleted:** an admin removes them under **Access**, which deletes them in Supabase at once. A last admin deletes the user in Supabase itself.
- **Take it along:** there is no export. It is an email address and a role.

## Against the standard

The numbers are those of the 2019 edition. The [2025 edition](https://www.dnv.com/news/2025/iso-iec-27701-standard-update-release/) replaced it and stands on its own, with other numbers. We have not compared Tyche with its text.

| Topic | Control | State |
|---|---|---|
| Purposes are written down | A.7.2.1 | Done, in the first table |
| Collect and use no more than needed | A.7.4.1, A.7.4.2, A.7.4.4 | Done. The model gets amounts only, and the profile stays in the browser |
| Tell people what is kept | A.7.3.2, A.7.3.3 | Partly. The docs say it, and the page behind an invitation links there. Who runs the server, and how to reach them, is not shown |
| Access, correction, deletion | A.7.3.6, A.7.3.9 | Partly, by asking an admin. Nothing on a blockchain can be deleted |
| How long things stay | A.7.4.7, A.7.4.8 | Partly. Supabase's audit log needs a setting, and logs and backups are up to whoever runs the server. The activity file has a largest size, not a date |
| Protection on the way | A.7.4.9 | Done with https in front. Without it only on your own computer |
| No automated decisions about people | A.7.3.10 | Not relevant: the agent decides about amounts |
| Legal basis, records, contracts, transfers to other countries, impact assessment | A.7.2.2, A.7.2.5, A.7.2.6, A.7.2.8, A.7.5.1 to A.7.5.3 | Open. Only whoever runs the server can do these. The tables above are a start for the records |
| What to do after a leak of personal data | 6.13 | Open. [SECURITY.md](../SECURITY.md#in-an-emergency) covers the money, not whom to tell. Under the GDPR the authority has to hear of it within 72 hours |
| Policy, roles, training, internal audit, management review | Clause 5 | Open. These belong to an organization, not to code |

## Before you let others in

1. Say who runs the server and how to reach you.
2. Keep names out of Supabase's audit table, as [Deployment](deployment.md#a-team) says.
3. Decide how long logs and backups stay.
4. Check which of the companies above get data, and whether you need a contract with them.
5. Write down whom you tell after a leak.
