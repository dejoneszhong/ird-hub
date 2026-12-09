"""指纹登入（WebAuthn passkey）。只存公钥，不存任何密码。

数据文件 auth.json（gst-data 卷，600）：{"enabled": bool, "credentials": [{id, publicKey, signCount, name, created}]}。
启用后，除 /healthz、/api/internal/*、登入接口和静态文件外都要先登入。
紧急恢复：设置环境变量 AUTH_DISABLE=1 重启，或删除数据卷里的 auth.json。
"""
import json, os, secrets, time
from datetime import datetime, timezone
from urllib.parse import urlparse
from webauthn import generate_registration_options, verify_registration_response, generate_authentication_options, verify_authentication_response, options_to_json
from webauthn.helpers import bytes_to_base64url, base64url_to_bytes
from webauthn.helpers.structs import AuthenticatorSelectionCriteria, UserVerificationRequirement, ResidentKeyRequirement, PublicKeyCredentialDescriptor

CHALLENGE_TTL = 300
MAX_CREDENTIALS = 10


def rp():
    origin = os.environ.get('APP_ORIGIN', 'http://localhost:8092')
    return urlparse(origin).hostname, origin


def load(s):
    d = s.read('auth.json', None) or {}
    return {'enabled': bool(d.get('enabled')), 'credentials': d.get('credentials') or []}


def store(s, d):
    s.save('auth.json', d)


def active(s):
    """是否要求登入：启用、有至少一个指纹，且没有被紧急开关关掉。"""
    if os.environ.get('AUTH_DISABLE') == '1':
        return False
    d = load(s)
    return d['enabled'] and bool(d['credentials'])


def public_list(d):
    return [{'id': c['id'], 'name': c['name'], 'created': c['created']} for c in d['credentials']]


def _checked(fn, **kw):
    """webauthn 的校验异常不是 ValueError，会变成笼统的 500；这里统一成看得懂的提示。"""
    try:
        return fn(**kw)
    except ValueError:
        raise
    except Exception:
        raise ValueError('指纹验证没有通过，请重试')


def _take_challenge(session, kind):
    c = session.pop('wa_' + kind, None)
    if not c or time.time() - c['at'] > CHALLENGE_TTL:
        raise ValueError('验证已过期，请重试')
    return base64url_to_bytes(c['v'])


def register_options(session, d):
    if len(d['credentials']) >= MAX_CREDENTIALS:
        raise ValueError('指纹最多登记 10 个')
    rp_id, _ = rp()
    opts = generate_registration_options(
        rp_id=rp_id, rp_name='IRD', user_id=b'ird-owner', user_name='owner', user_display_name='IRD',
        authenticator_selection=AuthenticatorSelectionCriteria(user_verification=UserVerificationRequirement.REQUIRED, resident_key=ResidentKeyRequirement.PREFERRED),
        exclude_credentials=[PublicKeyCredentialDescriptor(id=base64url_to_bytes(c['id'])) for c in d['credentials']])
    session['wa_reg'] = {'v': bytes_to_base64url(opts.challenge), 'at': time.time()}
    return json.loads(options_to_json(opts))


def register_verify(session, d, credential, name):
    rp_id, origin = rp()
    v = _checked(verify_registration_response,credential=credential, expected_challenge=_take_challenge(session, 'reg'), expected_rp_id=rp_id, expected_origin=origin, require_user_verification=True)
    cid = bytes_to_base64url(v.credential_id)
    if any(c['id'] == cid for c in d['credentials']):
        raise ValueError('这个指纹已经登记过了')
    name = ' '.join(str(name or '').split())[:40] or '指纹 ' + str(len(d['credentials']) + 1)
    d['credentials'].append({'id': cid, 'publicKey': bytes_to_base64url(v.credential_public_key), 'signCount': v.sign_count, 'name': name, 'created': datetime.now(timezone.utc).strftime('%Y-%m-%d')})
    return d


def login_options(session, d):
    if not d['credentials']:
        raise ValueError('还没有登记指纹')
    rp_id, _ = rp()
    opts = generate_authentication_options(rp_id=rp_id, user_verification=UserVerificationRequirement.REQUIRED,
                                           allow_credentials=[PublicKeyCredentialDescriptor(id=base64url_to_bytes(c['id'])) for c in d['credentials']])
    session['wa_auth'] = {'v': bytes_to_base64url(opts.challenge), 'at': time.time()}
    return json.loads(options_to_json(opts))


def login_verify(session, d, credential):
    rp_id, origin = rp()
    cid = credential.get('id') if isinstance(credential, dict) else None
    cred = next((c for c in d['credentials'] if c['id'] == cid), None)
    challenge = _take_challenge(session, 'auth')
    if not cred:
        raise ValueError('这个指纹没有登记')
    v = _checked(verify_authentication_response,credential=credential, expected_challenge=challenge, expected_rp_id=rp_id, expected_origin=origin,
                                       credential_public_key=base64url_to_bytes(cred['publicKey']), credential_current_sign_count=cred['signCount'], require_user_verification=True)
    cred['signCount'] = v.new_sign_count
    return d
