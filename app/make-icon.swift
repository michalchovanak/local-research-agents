// Draws the app icon. Usage: make-icon <out.iconset> [preview.png]
// A rounded-square tile on the standard macOS grid (824 of 1024, radius ~185) with a soft graphite gradient,
// a faint inner top highlight, the letters "LRA" in white (system rounded heavy face) and one small teal dot after it.
import AppKit
import CoreText

let args = CommandLine.arguments
guard args.count >= 2 else { FileHandle.standardError.write(Data("usage: make-icon out.iconset [preview.png]\n".utf8)); exit(2) }
let outDir = args[1]
let cs = CGColorSpace(name: CGColorSpace.sRGB)!
func rgb(_ hex: UInt32, _ a: CGFloat = 1) -> CGColor {
  CGColor(colorSpace: cs, components: [CGFloat((hex >> 16) & 0xFF) / 255, CGFloat((hex >> 8) & 0xFF) / 255, CGFloat(hex & 0xFF) / 255, a])!
}
let graphiteTop = rgb(0x3A3A3E)
let graphiteBottom = rgb(0x17171A)
let white = rgb(0xFFFFFF)
let teal = rgb(0x30B0C7)

/// System UI face, heavy weight, rounded design. Falls back to the plain heavy system face.
func pickFont(_ size: CGFloat) -> CTFont {
  let base = NSFont.systemFont(ofSize: size, weight: .heavy)
  if let rounded = base.fontDescriptor.withDesign(.rounded), let f = NSFont(descriptor: rounded, size: size) { return f as CTFont }
  return base as CTFont
}

func render(pixels: Int) -> CGImage {
  let ctx = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0, space: cs,
                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  ctx.scaleBy(x: CGFloat(pixels) / 1024, y: CGFloat(pixels) / 1024)
  ctx.interpolationQuality = .high
  ctx.setShouldAntialias(true)

  let tile = CGRect(x: 100, y: 100, width: 824, height: 824)
  let tilePath = CGPath(roundedRect: tile, cornerWidth: 185, cornerHeight: 185, transform: nil)

  // soft shadow under the tile, as on system icons
  ctx.saveGState()
  ctx.setShadow(offset: CGSize(width: 0, height: -10), blur: 24, color: rgb(0x000000, 0.28))
  ctx.addPath(tilePath)
  ctx.setFillColor(graphiteBottom)
  ctx.fillPath()
  ctx.restoreGState()

  // graphite gradient, top to bottom (the CG origin is bottom-left)
  ctx.saveGState()
  ctx.addPath(tilePath)
  ctx.clip()
  let grad = CGGradient(colorsSpace: cs, colors: [graphiteTop, graphiteBottom] as CFArray, locations: [0, 1])!
  ctx.drawLinearGradient(grad, start: CGPoint(x: 0, y: tile.maxY), end: CGPoint(x: 0, y: tile.minY), options: [])

  // faint 1 px inner highlight along the top edge, fading out within ~140 pt
  ctx.addPath(tilePath)
  ctx.setLineWidth(4)  // half of it falls outside the clip, leaving about 2 units (1 px at 512)
  ctx.replacePathWithStrokedPath()
  ctx.clip()
  let hl = CGGradient(colorsSpace: cs, colors: [rgb(0xFFFFFF, 0.30), rgb(0xFFFFFF, 0)] as CFArray, locations: [0, 1])!
  ctx.drawLinearGradient(hl, start: CGPoint(x: 0, y: tile.maxY), end: CGPoint(x: 0, y: tile.maxY - 140), options: [])
  ctx.restoreGState()

  // the word and its dot, centred as one group
  let fontSize: CGFloat = 270
  let font = pickFont(fontSize)
  let attr = NSAttributedString(string: "LRA", attributes: [.font: font, .foregroundColor: white, .kern: -fontSize * 0.012])
  let line = CTLineCreateWithAttributedString(attr)
  let b = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)  // actual glyph extents
  let dot = fontSize * 0.17
  let gap = fontSize * 0.07
  let groupW = b.width + gap + dot
  let originX = (1024 - groupW) / 2 - b.minX
  // capitals only, no descenders: centre the ink box vertically, nudged up a hair for optical balance
  let originY = (1024 - b.height) / 2 - b.minY + 6
  ctx.textPosition = CGPoint(x: originX, y: originY)
  ctx.setFillColor(white)
  CTLineDraw(line, ctx)

  // the dot sits on the baseline, right of the last letter
  let dotRect = CGRect(x: originX + b.maxX + gap, y: originY, width: dot, height: dot)
  ctx.setFillColor(teal)
  ctx.fillEllipse(in: dotRect)
  return ctx.makeImage()!
}

func writePNG(_ img: CGImage, _ path: String) {
  let rep = NSBitmapImageRep(cgImage: img)
  rep.size = NSSize(width: img.width, height: img.height)
  try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
}

try? FileManager.default.removeItem(atPath: outDir)
try! FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)
let sizes: [(String, Int)] = [
  ("icon_16x16", 16), ("icon_16x16@2x", 32), ("icon_32x32", 32), ("icon_32x32@2x", 64),
  ("icon_128x128", 128), ("icon_128x128@2x", 256), ("icon_256x256", 256), ("icon_256x256@2x", 512),
  ("icon_512x512", 512), ("icon_512x512@2x", 1024),
]
for (name, px) in sizes { writePNG(render(pixels: px), "\(outDir)/\(name).png") }
if args.count >= 3 { writePNG(render(pixels: 1024), args[2]) }
