# Evaluation walkthrough

## A five-minute demo

1. **Open the live link on a phone.** After the opening film, the login page already shows the live score. Log in, or choose "Just watch". The score moves every 2.5 seconds. Point at the ball numbers and the "AI" and "Auto" labels.
2. **Turn on airplane mode for 20 seconds.** The banner says "Offline, last updated at …". Open Scorecard: it still works. Turn it off: the badge says "Catching up", and every missed ball is in the feed.
3. **Sign up and pick a range for the next over.** Try to pick again: not possible. When the over ends, the points and the leaderboard appear by themselves.
4. **Chat from two windows.** Both see it at once. Send an abusive word: refused. Send six quickly: a countdown.
5. **Ask the match** "who is the top scorer?", by typing or by voice, then "who will win?". The second one is refused.
6. **No admin login at hand?** "Demo admin" on the login page shows the same controls on a practice match.
7. **Log in as admin** and open Admin. Choose "Six": it is on the other phone at once. Open `/admin` as a fan: refused.
8. **Turn on wicket alerts**, close the tab and wait for a wicket.

If an answer says "Auto", say why: the AI is on a free plan with a small daily quota, and the site is built to stay correct without it.

## How does a reconnecting fan get missed balls?

> Every ball has a sequence number without gaps. The client reconnects with the last one it has. The server first registers the connection, so new balls are kept aside for it. Then it replays everything after that number, and then sends the kept-aside balls without repeats.

- **Why register first?** If we read the missed balls first and registered afterwards, a ball bowled in between would be lost.
- **What if the client misses one anyway?** It sees a jump in the numbers and asks for the gap over HTTP.
- **Proof:** tests IT-14 to IT-18 in `ws.int.test.ts`. One replays more than 5,000 balls while new ones are being bowled.

## How do you stop the AI from inventing stats?

> The AI never writes a number or a sentence. It only chooses.

- **Commentary and highlights:** our code works out the sentences that are true for this ball or innings. The AI returns the id of the one to show. An id we did not offer is thrown away.
- **Ask:** the AI only decides what kind of question it is. The numbers come from our SQL, and the sentence is ours. Text from the question is never copied into the answer.
- **Trick questions:** the worst result is a true answer to a different question.
- **Proof:** in `ask.int.test.ts` a fake AI returns hostile replies, and no word or number of them reaches the answer. In `extras.int.test.ts` highlights are compared with the stored scorecard.

## What breaks first at 100,000 fans?

> Sending each ball. One server process sends to its fans one after another, so the last fan waits for all the others.

- **Measured:** one process on a laptop took 68.5 ms at worst for 1,000 fans and 153 ms for 4,000.
- **Estimate, not measured:** at that pace one process passes one second somewhere around 30,000 fans. 100,000 fans need at least four, better eight for reserve, on several machines. The Redis link is already built for that.
- **Next:** everyone reconnecting at the same moment. Each reconnect reads the match over HTTP. I would keep that answer in memory for a second, and spread reconnects over time. The client already waits a random time.
- **Then:** busy chat. Every message goes to everyone, so I would send a sample of them, or split fans into rooms.
- **Not the problem:** storing balls. It is one small transaction every 2.5 seconds, however many fans there are.

## Other questions to expect

| Question                               | Short answer                                                                                                            |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Two picks at the same moment?          | A unique rule in the database. In the test, 20 at once give one 200 and nineteen 409                                    |
| A pick just as the over starts?        | The pick and the first ball lock the same row, so one of them is clearly first                                          |
| Can someone make themselves admin?     | No. The role comes from the database. A `role` in the sign-up body is ignored                                           |
| What if the AI is slow?                | The ball has already been sent. After 8 seconds at the latest, it gets a ready-made line                                |
| Why is a wide not counted in the over? | Only legal balls count. The rules are in `packages/shared/src/engine`, with their own tests                             |
| What would you do with more time?      | A second machine, a paid AI plan for a line on each ball, and a measured check of how well the AI understands questions |
