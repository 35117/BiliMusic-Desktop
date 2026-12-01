import UIKit

enum ExtensionClipboard {
    private static let textLimit = 1024 * 1024
    private static let imageLimit = 512 * 1024

    static func perform(_ args: ExtensionClipboardArgs) -> [String: String] {
        let pasteboard = UIPasteboard.general
        switch (args.read, args.type) {
        case (true, "text"):
            guard let text = pasteboard.string else { return ["status": "not_found"] }
            guard text.utf8.count <= textLimit else { return ["status": "limit_exceeded"] }
            return ["status": "ok", "value": text]
        case (true, "image"):
            guard let image = pasteboard.image else { return ["status": "not_found"] }
            let width = image.size.width * image.scale
            let height = image.size.height * image.scale
            guard width <= 4096, height <= 4096, width * height * 4 <= 32 * 1024 * 1024 else {
                return ["status": "limit_exceeded"]
            }
            guard let bytes = image.pngData() else { return ["status": "invalid_argument"] }
            guard bytes.count <= imageLimit else { return ["status": "limit_exceeded"] }
            return ["status": "ok", "value": bytes.base64EncodedString()]
        case (false, "text"):
            guard let text = args.value else { return ["status": "invalid_argument"] }
            guard text.utf8.count <= textLimit else { return ["status": "limit_exceeded"] }
            pasteboard.string = text
        case (false, "image"):
            guard let value = args.value,
                  value.utf8.count <= ((imageLimit + 2) / 3) * 4,
                  let bytes = Data(base64Encoded: value), bytes.count <= imageLimit,
                  let image = UIImage(data: bytes) else { return ["status": "invalid_argument"] }
            pasteboard.image = image
        default:
            return ["status": "invalid_argument"]
        }
        return ["status": "ok"]
    }
}
