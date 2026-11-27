using System.Security.Cryptography;
using System.Text;

namespace AdoLens.Api.Services;

/// <summary>
/// Cifra los PAT con AES-256-GCM. La clave maestra llega por configuración
/// (Security:EncryptionKey, base64 de 32 bytes) y el id del usuario se usa como
/// datos asociados, de modo que un PAT cifrado sólo puede descifrarse en el
/// contexto del usuario propietario.
/// </summary>
public class PatProtector
{
    private readonly byte[] _key;

    public PatProtector(IConfiguration config)
    {
        var raw = config["Security:EncryptionKey"];
        if (string.IsNullOrWhiteSpace(raw))
            throw new InvalidOperationException("Falta Security:EncryptionKey (base64 de 32 bytes).");
        _key = Convert.FromBase64String(raw);
        if (_key.Length != 32)
            throw new InvalidOperationException("Security:EncryptionKey debe tener 32 bytes (AES-256).");
    }

    public string Protect(string plain, Guid ownerId)
    {
        var nonce = RandomNumberGenerator.GetBytes(AesGcm.NonceByteSizes.MaxSize);
        var data = Encoding.UTF8.GetBytes(plain);
        var cipher = new byte[data.Length];
        var tag = new byte[AesGcm.TagByteSizes.MaxSize];
        using var aes = new AesGcm(_key, tag.Length);
        aes.Encrypt(nonce, data, cipher, tag, ownerId.ToByteArray());
        return Convert.ToBase64String([.. nonce, .. tag, .. cipher]);
    }

    public string Unprotect(string protectedValue, Guid ownerId)
    {
        var all = Convert.FromBase64String(protectedValue);
        var nonce = all[..12];
        var tag = all[12..28];
        var cipher = all[28..];
        var plain = new byte[cipher.Length];
        using var aes = new AesGcm(_key, tag.Length);
        aes.Decrypt(nonce, cipher, tag, plain, ownerId.ToByteArray());
        return Encoding.UTF8.GetString(plain);
    }
}
