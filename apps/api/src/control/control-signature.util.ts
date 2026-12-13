import { createPublicKey, createPrivateKey, generateKeyPairSync, sign, verify } from 'crypto';
import { canonicalJson } from './frame';

export function generateKeyPairPem(): { publicKeyPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }) as string,
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
  };
}

export function signFrameForTest(
  frame: Record<string, unknown>,
  privateKeyPem: string,
): Record<string, unknown> & { sig: string } {
  const { sig: _drop, ...rest } = frame as Record<string, unknown> & { sig?: string };
  const msg = Buffer.from(canonicalJson(rest), 'utf8');
  const sigBuf = sign(null, msg, createPrivateKey(privateKeyPem));
  return { ...rest, sig: sigBuf.toString('base64') };
}

export function verifyFrameSig(
  frame: Record<string, unknown> & { sig?: string },
  publicKeyPem: string,
): boolean {
  if (typeof frame.sig !== 'string' || frame.sig.length === 0) return false;
  const { sig, ...rest } = frame;
  const msg = Buffer.from(canonicalJson(rest), 'utf8');
  try {
    return verify(null, msg, createPublicKey(publicKeyPem), Buffer.from(sig, 'base64'));
  } catch {
    return false;
  }
}
