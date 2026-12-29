# Testing a version

One tester runs all tests, on the candidates of a version. Nobody else tests, also not after a change of their own: two runs at once make each other fail, and then nobody knows what a failure means.

**Candidates.** A candidate is a commit with a tag, such as `v1.6.0-rc.1`. Containers and sharing stay off on production until they went well on an empty server.

**A candidate goes through these steps:**

1. A new one is made when every known failure has a repair. Everything that is finished by then goes in.
2. It goes to the test place, so that it can be tried during the tests. Never while somebody has Claude at work or is in a call there.
3. The tests that failed last time run first: that takes about a minute. If one still fails, it goes back to who repairs it.
4. Then one whole run on exactly that commit, to the end, so that all failures are known at once. What is finished meanwhile does not stop it, and goes in the next candidate.
5. Production gets only the commit that passed the whole run, after a yes from the person whose home base it is.

**What is tested, and when, the tester chooses.** Not every change gets a test. While somebody repairs known failures, the tester already tests what is new.

**A failure** is one of three: the program is wrong, the test is wrong, or the computer was too busy. The tester says which, and why. "Too busy" needs proof too: it passes alone, several times, and the time it took is known. The tester repairs nothing in the program.

**A changed test** needs a reason, and the tester judges it. The question is each time: would it still see the fault that it was made for? A test is never made easier because it fails.

**A skipped test is not a pass.** It is named in the report.

**Running**, one at a time, on half of the computer:

    flock /tmp/home-base-turn.lock nice -n 15 taskset -c 0-9 npm run check all                          # the whole run, in a clean copy of the commit
    flock /tmp/home-base-turn.lock nice -n 15 taskset -c 0-9 node scripts/tests.ts 2 tests/chat.test.ts # some files

`/tmp/home-base-turn.lock` is the turn: who holds it runs alone.

The whole run notes a pass in git (`refs/passed/<commit>`), and `scripts/to-live.sh` refuses a commit without it. It names what was not run, and then notes no pass. Of each run is kept: commit, time, how many passed and failed, and the names of what was skipped.
