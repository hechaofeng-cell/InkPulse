import AVFoundation
import Foundation

// Resolve an installed system voice by identifier. Never substitute a
// different voice silently when the requested asset is unavailable.
guard CommandLine.arguments.count == 3,
      let voice = AVSpeechSynthesisVoice(identifier: CommandLine.arguments[1]),
      let text = String(data: FileHandle.standardInput.readDataToEndOfFile(), encoding: .utf8)
else { exit(1) }

let output = URL(fileURLWithPath: CommandLine.arguments[2])
let synthesizer = AVSpeechSynthesizer()
let utterance = AVSpeechUtterance(string: text)
utterance.voice = voice

// Some voices end with a one-frame buffer. Finalize the WAV on didFinish.
final class Writer: NSObject, AVSpeechSynthesizerDelegate {
    private var file: AVAudioFile?

    func append(_ buffer: AVAudioBuffer) {
        guard let pcm = buffer as? AVAudioPCMBuffer, pcm.frameLength > 0 else { return }
        do {
            if file == nil {
                file = try AVAudioFile(forWriting: output, settings: [
                    AVFormatIDKey: kAudioFormatLinearPCM,
                    AVSampleRateKey: pcm.format.sampleRate,
                    AVNumberOfChannelsKey: pcm.format.channelCount,
                    AVLinearPCMBitDepthKey: 16,
                    AVLinearPCMIsFloatKey: false,
                    AVLinearPCMIsBigEndianKey: false
                ], commonFormat: pcm.format.commonFormat, interleaved: pcm.format.isInterleaved)
            }
            try file?.write(from: pcm)
        } catch {
            exit(2)
        }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        guard file != nil else { exit(3) }
        file = nil
        exit(0)
    }
}

let writer = Writer()
synthesizer.delegate = writer
synthesizer.write(utterance, toBufferCallback: writer.append)
RunLoop.main.run()
