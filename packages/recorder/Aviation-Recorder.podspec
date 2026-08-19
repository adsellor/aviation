require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "Aviation-Recorder"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = "https://github.com/adsellor/react-native-aviation"
  s.license      = "MIT"
  s.authors      = "adsellor"

  s.platforms    = { :ios => min_ios_version_supported }
  s.source       = { :git => "https://github.com/adsellor/react-native-aviation.git", :tag => "v#{s.version}" }

  # Nitrogen generated code expects "AviationRecorder", not the CocoaPods
  # default of "Aviation_Recorder".
  s.module_name  = "AviationRecorder"

  s.source_files = [
    "ios/**/*.{swift}",
    "ios/**/*.{h,m,mm}",
  ]

  # Import AviationEngineRegistry from the Aviation pod into this module's
  # umbrella header, so Swift can bind to an engine without `import Aviation`.
  s.public_header_files = [
    "ios/AviationRecorderImports.h",
  ]

  s.dependency 'React-jsi'
  s.dependency 'React-callinvoker'
  s.dependency 'Aviation'

  load 'nitrogen/generated/ios/AviationRecorder+autolinking.rb'
  add_nitrogen_files(s)

  install_modules_dependencies(s)
end
