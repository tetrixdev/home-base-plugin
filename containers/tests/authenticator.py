"""A passkey device in software. Written against the WebAuthn standard, not against our code."""
import base64, hashlib, json, secrets, struct
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


class Device:
    def __init__(self, counting=False):
        self.key, self.id, self.count, self.counting = ec.generate_private_key(ec.SECP256R1()), secrets.token_bytes(16), 0, counting

    def data(self, rp, flags, more=b""):
        self.count += self.counting
        return hashlib.sha256(rp.encode()).digest() + bytes([flags]) + struct.pack(">I", self.count) + more

    def client(self, type, challenge, origin, more):
        return json.dumps({"type": type, "challenge": challenge, "origin": origin, "crossOrigin": False, **more}).encode()

    def public(self):
        """As home base keeps it: the number of the passkey, and the public key in COSE."""
        n = self.key.public_key().public_numbers()
        return {"id": b64(self.id), "key": b64(b"\xa5\x01\x02\x03\x26\x20\x01\x21\x58\x20" + n.x.to_bytes(32) + b"\x22\x58\x20" + n.y.to_bytes(32))}

    def make(self, options, origin):
        """A new passkey, for home base. Its options and answers are those of the browser."""
        o = options["publicKey"]
        cose = base64.urlsafe_b64decode(self.public()["key"] + "==")
        data = self.data(o["rp"]["id"], 0x45, bytes(16) + struct.pack(">H", 16) + self.id + cose)
        attestation = b"\xa3\x63fmt\x64none\x67attStmt\xa0\x68authData\x58" + bytes([len(data)]) + data
        return {"id": b64(self.id), "rawId": b64(self.id), "type": "public-key", "clientExtensionResults": {}, "response": {
            "clientDataJSON": b64(self.client("webauthn.create", o["challenge"], origin, {})), "attestationObject": b64(attestation), "transports": ["internal"]}}

    def sign(self, options, origin, rp=None, flags=0x05, challenge=None, type="webauthn.get", **more):
        o = options["publicKey"]
        data = self.data(rp or o["rpId"], flags)
        client = self.client(type, challenge or o["challenge"], origin, more)
        signature = self.key.sign(data + hashlib.sha256(client).digest(), ec.ECDSA(hashes.SHA256()))
        return {"id": b64(self.id), "rawId": b64(self.id), "type": "public-key", "clientExtensionResults": {}, "response": {
            "clientDataJSON": b64(client), "authenticatorData": b64(data), "signature": b64(signature)}}
