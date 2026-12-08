import Foundation

public struct FileDevice: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let platform: String
    public let connected: Bool
    public let available: Bool
    public let local: Bool
}

public struct FileRoot: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let label: String
    /// True only for the Orion server's Dropped files, the one folder that accepts new files.
    public let writable: Bool

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        label = try container.decode(String.self, forKey: .label)
        writable = try container.decodeIfPresent(Bool.self, forKey: .writable) ?? false
    }

    private enum CodingKeys: String, CodingKey { case id, label, writable }
}

/// A file this Mac sent to the Orion server's Dropped files, under the name the server gave it.
public struct DroppedFile: Decodable, Sendable {
    public let rootId: String
    public let path: String
    public let name: String
    public let sizeBytes: Int64
}

struct DroppedFolder: Decodable { let path: String }

/// What one drop will send: the chosen files, and every file and folder inside chosen folders.
/// Paths are relative to Dropped files and start with the chosen folder's own name.
public struct DropPlan: Equatable, Sendable {
    public var folders: [String] = []
    public var files: [DropFile] = []
    /// Hidden files and links left on this Mac. A link could point anywhere, so none is followed.
    /// A project's `.env` files are the exception to hidden: Files shows them, so they go too.
    public var skipped = 0

    /// A project's settings file (`.env`, `.env.local`, or a `.env (2)` copy). Only ever a file:
    /// a folder with such a name (a Python virtualenv) stays hidden.
    public static func isSettingsFile(_ name: String) -> Bool {
        name == ".env" || name.hasPrefix(".env.") || name.hasPrefix(".env (")
    }

    public struct DropFile: Equatable, Sendable {
        public let source: URL
        public let path: String
    }

    public static let fileLimit = 5000

    public static func make(_ urls: [URL]) throws -> DropPlan {
        var plan = DropPlan()
        for url in urls {
            // Two chosen items with one name (two "Photos" folders) stay apart.
            var name = url.lastPathComponent
            var copy = 2
            while plan.folders.contains(name) || plan.files.contains(where: { $0.path == name }) {
                name = "\(url.deletingPathExtension().lastPathComponent) (\(copy))\(url.pathExtension.isEmpty ? "" : ".\(url.pathExtension)")"
                copy += 1
            }
            let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey])
            let hidden = url.lastPathComponent.hasPrefix(".")
                && !(values?.isRegularFile == true && Self.isSettingsFile(url.lastPathComponent))
            if hidden || values?.isSymbolicLink == true {
                plan.skipped += 1
            } else if values?.isRegularFile == true {
                plan.files.append(DropFile(source: url, path: name))
            } else if values?.isDirectory == true {
                plan.folders.append(name)
                // Relative paths, no link followed or descended into.
                guard let walker = FileManager.default.enumerator(atPath: url.path) else { continue }
                while let relative = walker.nextObject() as? String {
                    let type = walker.fileAttributes?[.type] as? FileAttributeType
                    let leaf = (relative as NSString).lastPathComponent
                    if leaf.hasPrefix(".") && !(type == .typeRegular && Self.isSettingsFile(leaf)) {
                        if type == .typeDirectory { walker.skipDescendants() }
                        plan.skipped += 1
                    } else if type == .typeDirectory {
                        plan.folders.append("\(name)/\(relative)")
                    } else if type == .typeRegular {
                        plan.files.append(DropFile(source: url.appendingPathComponent(relative), path: "\(name)/\(relative)"))
                    } else {
                        plan.skipped += 1
                    }
                    if plan.files.count > fileLimit { throw DropPlanError.tooManyFiles }
                }
            } else {
                plan.skipped += 1
            }
        }
        return plan
    }
}

public enum DropPlanError: LocalizedError {
    case tooManyFiles
    public var errorDescription: String? {
        "That is more than \(DropPlan.fileLimit) files. Choose a smaller folder, or send it in parts."
    }
}

public struct DeviceFile: Decodable, Identifiable, Equatable, Sendable {
    public let name: String
    public let kind: String
    public let sizeBytes: Int64
    public let modifiedAt: Date
    public let revision: String
    public var id: String { name }
    public var isDirectory: Bool { kind == "directory" }
    public var sizeLabel: String {
        isDirectory ? "Folder" : ByteCountFormatter.string(fromByteCount: sizeBytes, countStyle: .file)
    }
}

public struct DeviceFileInfo: Decodable, Sendable {
    public let name: String
    public let sizeBytes: Int64
    public let revision: String
    public let previewKind: String
    public let mimeType: String
}

struct FileDevicesResponse: Decodable {
    let devices: [FileDevice]
    let gatewayUnavailable: Bool
}
struct FileRootsResponse: Decodable { let roots: [FileRoot] }
public struct FileListing: Decodable, Sendable {
    public let entries: [DeviceFile]
    public let nextOffset: Int?
    public let scanTruncated: Bool
}

enum DeviceFileRequest {
    static func path(deviceId: String, action: String, root: String? = nil, path: String = "", revision: String? = nil, offset: Int? = nil, preview: Bool = false) -> String {
        let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/?#%"))
        let encodedId = deviceId.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
        var components = URLComponents()
        components.path = "files/\(encodedId)/\(action)"
        var items: [URLQueryItem] = []
        if let root {
            items.append(URLQueryItem(name: "root", value: root))
            items.append(URLQueryItem(name: "path", value: path))
        }
        if let revision { items.append(URLQueryItem(name: "revision", value: revision)) }
        if let offset { items.append(URLQueryItem(name: "offset", value: String(offset))) }
        if action == "content" { items.append(URLQueryItem(name: preview ? "preview" : "download", value: "1")) }
        // Set the path as already encoded to avoid double-encoding a device id.
        components.percentEncodedPath = "files/\(encodedId)/\(action)"
        if !items.isEmpty { components.queryItems = items }
        // Express decodes query values as form data, where a literal plus means a space.
        components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return components.string ?? ""
    }

    /// Sending a file to, or removing a file or folder from, the Orion server's Dropped files.
    /// `folder` makes a folder there instead. Paths are relative to Dropped files.
    static func drop(path: String, folder: Bool = false) -> String {
        var components = URLComponents()
        components.percentEncodedPath = folder ? "files/local/drops/folders" : "files/local/drops"
        components.queryItems = [URLQueryItem(name: "path", value: path)]
        components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return components.string ?? ""
    }
}
