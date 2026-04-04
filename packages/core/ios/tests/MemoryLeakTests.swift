import XCTest
@testable import Aviation

class MemoryLeakTests: XCTestCase {
    
    func testEngineLifecycle() {
        autoreleasepool {
            weak var weakEngine: HybridPlaybackEngine?
            
            do {
                let engine = HybridPlaybackEngineFactory.shared.getEngine()
                weakEngine = engine
                
                let item = MediaItem.create(uri: "test.mp3")
                engine.loadAndPlay(item)
                engine.stop()
            }
            
            XCTAssertNil(weakEngine, "Engine should be deallocated")
        }
    }
    
    func testVideoViewLifecycle() {
        autoreleasepool {
            weak var weakView: HybridVideoView?
            
            do {
                let engine = HybridPlaybackEngineFactory.shared.getEngine()
                let view = HybridVideoView()
                weakView = view
                
                view.setEngine(engine)
                view.removeFromSuperview()
            }
            
            XCTAssertNil(weakView, "VideoView should be deallocated")
        }
    }
    
    func testObserverCleanup() {
        let engine = HybridPlaybackEngineFactory.shared.getEngine()
        var observerCount = 0
        
        for _ in 0..<100 {
            let observer = engine.onStateChange { _ in
                observerCount += 1
            }
            observer.invalidate()
        }
        
        engine.play()
        XCTAssertEqual(observerCount, 0, "All observers should be removed")
    }
    
    func testQueueMemoryManagement() {
        let engine = HybridPlaybackEngineFactory.shared.getEngine()
        
        autoreleasepool {
            var items: [MediaItem] = []
            for i in 0..<1000 {
                items.append(MediaItem.create(uri: "test\(i).mp3"))
            }
            engine.setQueue(items)
        }
        
        engine.clearQueue()
        
        // Measure memory after clearing
        let info = ProcessInfo.processInfo
        let memoryUsage = info.physicalMemory
        XCTAssertLessThan(memoryUsage, 100_000_000, "Memory should be released after queue clear")
    }
    
    func testConcurrentAccess() {
        let engine = HybridPlaybackEngineFactory.shared.getEngine()
        let expectation = XCTestExpectation(description: "Concurrent access")
        let queue = DispatchQueue(label: "test", attributes: .concurrent)
        
        for i in 0..<100 {
            queue.async {
                let item = MediaItem.create(uri: "test\(i).mp3")
                engine.loadAndPlay(item)
                engine.pause()
                engine.play()
                engine.stop()
                
                if i == 99 {
                    expectation.fulfill()
                }
            }
        }
        
        wait(for: [expectation], timeout: 10)
    }
}