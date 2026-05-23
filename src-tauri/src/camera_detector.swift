import AVFoundation
import Vision
import Foundation

class Detector: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    let session = AVCaptureSession()
    var lastOutput = Date()
    let interval: TimeInterval = 0.1

    override init() {
        super.init()
        checkPermissionAndSetup()
    }

    func checkPermissionAndSetup() {
        let status = AVCaptureDevice.authorizationStatus(for: .video)
        fputs("[swift] 카메라 권한 상태: \(status.rawValue)\n", stderr)

        switch status {
        case .authorized:
            fputs("[swift] 권한 허용됨, 카메라 시작\n", stderr)
            setup()
        case .notDetermined:
            fputs("[swift] 권한 미결정, 요청 중...\n", stderr)
            AVCaptureDevice.requestAccess(for: .video) { granted in
                if granted {
                    fputs("[swift] 권한 허용됨\n", stderr)
                    self.setup()
                } else {
                    fputs("[swift] 권한 거부됨\n", stderr)
                    print("{\"error\":\"camera_denied\"}")
                    exit(1)
                }
            }
        case .denied:
            fputs("[swift] 권한 거부됨 - 시스템 설정에서 카메라 권한을 허용해주세요\n", stderr)
            print("{\"error\":\"camera_denied\"}")
            exit(1)
        case .restricted:
            fputs("[swift] 카메라 접근 제한됨\n", stderr)
            print("{\"error\":\"camera_restricted\"}")
            exit(1)
        @unknown default:
            fputs("[swift] 알 수 없는 권한 상태\n", stderr)
            exit(1)
        }
    }

    func setup() {
        session.sessionPreset = .vga640x480
        guard let camera = AVCaptureDevice.default(for: .video) else {
            fputs("[swift] 카메라 장치를 찾을 수 없음\n", stderr)
            print("{\"error\":\"no_camera\"}")
            exit(1)
        }
        fputs("[swift] 카메라 장치: \(camera.localizedName)\n", stderr)

        guard let input = try? AVCaptureDeviceInput(device: camera) else {
            fputs("[swift] 카메라 입력 생성 실패\n", stderr)
            print("{\"error\":\"input_failed\"}")
            exit(1)
        }

        session.addInput(input)
        let output = AVCaptureVideoDataOutput()
        output.alwaysDiscardsLateVideoFrames = true
        output.setSampleBufferDelegate(self, queue: DispatchQueue(label: "cam"))
        session.addOutput(output)
        session.startRunning()
        fputs("[swift] 세션 시작됨\n", stderr)
    }

    func captureOutput(
        _ output: AVCaptureOutput,
        didOutput sampleBuffer: CMSampleBuffer,
        from connection: AVCaptureConnection
    ) {
        let now = Date()
        guard now.timeIntervalSince(lastOutput) >= interval else { return }
        lastOutput = now

        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }

        let request = VNDetectFaceRectanglesRequest { req, _ in
            let json: String
            if let face = (req.results as? [VNFaceObservation])?.first {
                let ratio = face.boundingBox.width
                fputs("[swift] 얼굴 감지됨 ratio=\(String(format: "%.4f", ratio))\n", stderr)
                json = "{\"faceRatio\":\(String(format: "%.4f", ratio)),\"detected\":true}"
            } else {
                json = "{\"faceRatio\":0,\"detected\":false}"
            }
            print(json)
            fflush(stdout)
        }
        try? VNImageRequestHandler(cvPixelBuffer: pixelBuffer, options: [:]).perform([request])
    }
}

let detector = Detector()
RunLoop.main.run()
