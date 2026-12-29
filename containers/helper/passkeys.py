"""The owner's passkeys: who signed one question. Starts nothing and knows nothing of containers.

The passkeys are made in home base, which runs as the same account as Claude and so is not trusted here. It offers
public keys; one counts only after it signed on our own page, opened with a link that only the administrator saw,
and after they said in their own terminal that it was them.
"""
import hashlib, hmac, json, secrets, struct, threading, time

from fido2 import cbor
from fido2.cose import CoseKey
from fido2.server import Fido2Server
from fido2.utils import websafe_decode, websafe_encode
from fido2.webauthn import AttestedCredentialData, PublicKeyCredentialRpEntity, UserVerificationRequirement

ASK_SECONDS, LINK_SECONDS = 5 * 60, 30 * 60
AT_LEAST = 2                                     # so that losing one does not lock the owner out
CREDENTIAL = r"[A-Za-z0-9_-]{16,1400}"
AGAIN = "This passkey was not accepted. Please try again."


class Refused(Exception):
    """Said to whoever asked, in these words."""


def digest(secret):
    return hashlib.sha256(secret.encode()).hexdigest()


def plain(value):
    """For JSON."""
    return websafe_encode(value) if isinstance(value, bytes) else dict(value) if hasattr(value, "keys") else str(value)


class Questions:
    """Whoever reaches the page can ask for any number of these. So they are sealed, not remembered: nobody can push out
    the one the owner is answering. Each is for one purpose, and what it is for can only be done once."""

    def __init__(self):
        self.key = secrets.token_bytes(32)

    def seal(self, body, purpose):
        return hmac.digest(self.key, body + purpose.encode(), "sha256")

    def ask(self, purpose):
        body = struct.pack(">Q", int(time.time()) + ASK_SECONDS) + secrets.token_bytes(16)
        return body + self.seal(body, purpose)

    def ours(self, question, purpose):
        body, seal = question[:24], question[24:]
        return hmac.compare_digest(seal, self.seal(body, purpose)) and struct.unpack(">Q", body[:8])[0] > time.time()


class Passkeys:
    def __init__(self, state, home, origin):
        """`home`: the name of home base, which its passkeys belong to. The browser signs which page asked, and only
        `origin` counts, so what is signed on home base's own page is worth nothing here."""
        self.state, self.home, self.origin, self.lock = state, home, origin, threading.RLock()
        self.questions, self.link = Questions(), None
        self.fido = Fido2Server(PublicKeyCredentialRpEntity(id=home, name="Home base"), verify_origin=lambda o: o == self.origin)

    def keys(self):
        """Those of another name came before home base moved, and work nowhere now."""
        return [k for k in self.state.data["keys"] if k["home"] == self.home]

    def ask(self, purpose, keys):
        options, _ = self.fido.authenticate_begin([self.credential(k) for k in keys], user_verification=UserVerificationRequirement.REQUIRED,
                                                  challenge=self.questions.ask(purpose))
        return dict(options)

    @staticmethod
    def credential(key):
        return AttestedCredentialData.create(bytes(16), websafe_decode(key["id"]), CoseKey.parse(cbor.decode(websafe_decode(key["key"]))))

    def signed(self, purpose, keys, answer):
        """Which of these keys signed this, when everything about it is right."""
        try:
            said = json.loads(websafe_decode(answer["response"]["clientDataJSON"]))
            question = websafe_decode(said["challenge"])
            if not self.questions.ours(question, purpose) or said.get("crossOrigin") or said.get("topOrigin"):
                raise ValueError("not ours, or from a frame")
            used = self.fido.authenticate_complete({"challenge": websafe_encode(question), "user_verification": UserVerificationRequirement.REQUIRED},
                                                   [self.credential(k) for k in keys], answer)
            counter = struct.unpack(">I", websafe_decode(answer["response"]["authenticatorData"])[33:37])[0]
            key = next(k for k in keys if websafe_decode(k["id"]) == used.credential_id)
            if counter <= key["counter"] and (counter or key["counter"]):
                raise ValueError("it goes back: a copy")
        except Exception:
            raise Refused(AGAIN) from None
        return key, counter

    # --- the signature under one request ---

    def ask_owner(self, number):
        with self.lock:
            if len(self.keys()) < AT_LEAST:
                raise Refused(f"{AT_LEAST} passkeys have to be able to approve, on two devices; now {len(self.keys())} can. On the server: sudo hbc link")
            return self.ask(f"request {number}", self.keys())

    def approved(self, number, answer):
        with self.lock:
            key, key["counter"] = self.signed(f"request {number}", self.keys(), answer)
            self.state.save()

    def forget(self, id):
        """Home base says that a passkey is gone there. Without a signature, because this only takes something away."""
        with self.lock:
            self.state.data["keys"] = [k for k in self.state.data["keys"] if k["id"] != id]
            if self.link:
                self.link["keys"] = [k for k in self.link["keys"] if k["id"] != id]
            self.state.save()

    # --- which passkeys count: with a link that only the administrator gets ---

    def make_link(self, replace, keys):
        """`keys`: what home base has now. One that comes there later is not in this link."""
        try:
            offered = [{"id": str(k["id"]), "key": str(k["key"]), "counter": 0, "home": self.home} for k in keys[:50]]
            for k in offered:
                self.credential(k)
        except Exception:
            raise Refused("Home base gave a passkey that can not be read.") from None
        if not offered:
            raise Refused("Home base has no passkey yet. Make that one first: ./home-base link")
        secret = secrets.token_urlsafe(32)
        with self.lock:
            self.link = {"hash": digest(secret), "until": time.time() + LINK_SECONDS, "replace": replace == "yes", "keys": offered, "used": None}
        return {"link": f"{self.origin}/#setup={secret}", "minutes": LINK_SECONDS // 60}

    def open_link(self, link):
        now = self.link
        if not now or now["until"] <= time.time() or not hmac.compare_digest(now["hash"], digest(link)):
            raise Refused("This link has expired or was replaced. Make a new one on the server: sudo hbc link")
        return now

    def unused(self, link):
        now = self.open_link(link)
        if now["used"]:
            raise Refused("This link was used already. Answer in the terminal, or make a new one there: sudo hbc link")
        return now

    def ask_join(self, link):
        with self.lock:
            return {"options": self.ask(f"link {digest(link)}", self.unused(link)["keys"])}

    def join(self, link, answer, address):
        with self.lock:
            now = self.unused(link)
            key, counter = self.signed(f"link {digest(link)}", now["keys"], answer)
            now["used"] = {"key": {**key, "counter": counter, "made": int(time.time())}, "address": address}

    def link_used(self, link):
        with self.lock:
            used = self.open_link(link)["used"]
            return {"used": used and {"address": used["address"], "at": used["key"]["made"]}}

    def accept(self, link, yes):
        """The administrator's own word on whose passkey that was."""
        with self.lock:
            now = self.open_link(link)
            self.link = None
            if not now["used"] or yes != "yes":
                return {"passkeys": len(self.keys())}
            key = now["used"]["key"]
            if not any(k["id"] == key["id"] for k in now["keys"]):
                raise Refused("That passkey was removed meanwhile.")
            self.state.data["keys"] = [*([] if now["replace"] else [k for k in self.keys() if k["id"] != key["id"]]), key]
            self.state.save()
            return {"passkeys": len(self.keys())}
