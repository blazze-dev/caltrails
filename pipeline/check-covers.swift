// Which covers are not pictures of the outdoors: vehicles, animals, people, food, documents,
// signs, buildings, rooms and close-ups. Apple's Vision framework labels the cached thumbnails on
// this Mac; nothing is uploaded and nothing is fetched.
//
//   swift pipeline/check-covers.swift norcal [--why]
//   swift pipeline/check-covers.swift --all [--why]
//   swift pipeline/check-covers.swift --review [--why]
//
// Prints one Commons file name a line, ready for pipeline/curated/photo-block.txt; files already
// listed there are left out. A region checks the covers its photos file holds; --all checks every
// cached thumbnail; --review the pictures build-photos --review found waiting. After adding the names, run build-photos again (it works from the cache), then
// this again for the pictures that took their places. --why adds the reason after a tab.

import Foundation

#if canImport(Vision) && canImport(CryptoKit)
import CryptoKit
import Vision

// A label at or over its limit drops the picture. The limits are low on purpose: a doubtful
// photo costs less than a wrong one, since the next candidate or the park's photo takes its place.
let limits: [(reason: String, labels: [String], atLeast: Float)] = [
    ("vehicle", ["vehicle", "automobile", "sportscar", "truck", "bus", "motorcycle", "bicycle", "aircraft", "airplane", "train"], 0.20),
    ("animal", ["animal", "fish", "bird", "reptile", "insect", "arachnid", "amphibian"], 0.15),
    ("person", ["people", "adult", "child"], 0.50),
    ("food", ["food", "drink"], 0.30),
    ("document", ["document", "printed_page", "screenshot", "map", "chart"], 0.30),
    ("sign", ["sign", "banner", "street_sign"], 0.20),
    ("building", ["building", "house", "domicile", "skyscraper"], 0.35),
    ("interior", ["interior_room", "computer", "consumer_electronics"], 0.30),
    ("object", ["mailbox"], 0.08),
]
// Something of the outdoors has to be there at all.
let scene = ["outdoor", "land", "sky", "water_body", "forest", "vegetation", "trail"]
// A sky with none of these under it is a picture of clouds.
let ground = ["land", "water_body", "plant", "hill", "mountain", "forest", "vegetation", "grass", "rocks"]
// Leaves and flowers filling the frame, with no ground or sky behind them.
let closeUp = ["plant", "foliage", "flower", "blossom"]
// A person box over this share of the frame fills it.
let personShare: CGFloat = 0.08

func doubt(_ url: URL) -> String? {
    let classify = VNClassifyImageRequest()
    let humans = VNDetectHumanRectanglesRequest()
    humans.upperBodyOnly = false
    do { try VNImageRequestHandler(url: url).perform([classify, humans]) } catch { return "unreadable" }
    var found: [String: Float] = [:]
    for o in classify.results ?? [] { found[o.identifier] = o.confidence }
    func top(_ labels: [String]) -> Float { labels.map { found[$0] ?? 0 }.max() ?? 0 }
    if (humans.results ?? []).contains(where: { $0.boundingBox.width * $0.boundingBox.height >= personShare }) { return "person fills the frame" }
    // Power pylons count as buildings to Vision; a marsh with a line of them is still a view.
    for l in limits where top(l.labels) >= l.atLeast && !(l.reason == "building" && top(["pylon"]) >= l.atLeast) { return "\(l.reason) \(String(format: "%.2f", top(l.labels)))" }
    if top(scene) < 0.20 { return "no outdoor scene" }
    if top(["sky"]) >= 0.60 && top(ground) < 0.25 { return "sky alone" }
    if top(closeUp) >= 0.60 && top(["outdoor", "land", "sky"]) < 0.20 { return "close-up of a plant" }
    return nil
}

let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
var args = Array(CommandLine.arguments.dropFirst())
let why = args.contains("--why")
args.removeAll { $0 == "--why" }
guard let what = args.first else {
    FileHandle.standardError.write("usage: swift pipeline/check-covers.swift <region>|--all|--review [--why]\n".data(using: .utf8)!)
    exit(2)
}

func json(_ data: Data) -> [String: Any]? { (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] }

var names: [String] = []
if what == "--all" {
    let info = (try? String(contentsOf: here.appendingPathComponent(".cache/commons/info.jsonl"), encoding: .utf8)) ?? ""
    for line in info.split(separator: "\n") {
        if let title = json(Data(line.utf8))?["title"] as? String { names.append(String(title.dropFirst("File:".count))) }
    }
} else if what == "--review" {
    let list = (try? String(contentsOf: here.appendingPathComponent(".cache/commons/review.txt"), encoding: .utf8)) ?? ""
    names = list.split(separator: "\n").map(String.init)
} else {
    let file = here.appendingPathComponent("out/\(what)/\(what)-photos.json")
    guard let data = try? Data(contentsOf: file), let photos = json(data) else {
        FileHandle.standardError.write("no photos file for \(what): run build-photos first\n".data(using: .utf8)!)
        exit(1)
    }
    for kind in ["hikes", "parks"] {
        for list in (photos[kind] as? [String: [[String: Any]]] ?? [:]).values {
            if let first = list.first, first["cover"] != nil, let name = first["file"] as? String { names.append(name) }
        }
    }
}

let listed = Set(((try? String(contentsOf: here.appendingPathComponent("curated/photo-block.txt"), encoding: .utf8)) ?? "").split(separator: "\n").map(String.init))
let thumbs = here.appendingPathComponent(".cache/commons/thumbs")
var checked = 0
var dropped = 0
for name in Set(names).sorted() where !listed.contains(name) {
    let hash = Insecure.SHA1.hash(data: Data("File:\(name)".utf8)).map { String(format: "%02x", $0) }.joined()
    let image = thumbs.appendingPathComponent("\(hash).jpg")
    if !FileManager.default.fileExists(atPath: image.path) { continue }
    checked += 1
    // Vision holds on to each image until the pool drains; thousands of covers need that.
    let reason = autoreleasepool { doubt(image) }
    if let reason {
        dropped += 1
        print(why ? "\(name)\t\(reason)" : name)
    }
}
FileHandle.standardError.write("checked \(checked) images, \(dropped) not outdoor scenes\n".data(using: .utf8)!)
#else
print("check-covers needs Apple's Vision framework (macOS); nothing was checked.")
#endif
