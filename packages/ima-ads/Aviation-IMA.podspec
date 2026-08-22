require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "Aviation-IMA"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = "https://github.com/adsellor/react-native-aviation"
  s.license      = "MIT"
  s.authors      = "adsellor"

  s.platforms    = { :ios => min_ios_version_supported }
  s.source       = { :git => "https://github.com/adsellor/react-native-aviation.git", :tag => "v#{s.version}" }

  # Override the module name so it matches what Nitrogen expects.
  # CocoaPods would default to "Aviation_IMA" (hyphen → underscore),
  # but Nitrogen generated code expects "AviationIMA".
  s.module_name  = "AviationIMA"

  s.source_files = [
    "ios/**/*.{swift}",
    "ios/**/*.{h,m,mm}",
  ]

  # Import AviationEngineRegistry from the Aviation pod into this module's
  # umbrella header. This lets Swift code in Aviation-IMA use the ObjC
  # class without `import Aviation` (which fails due to C++ headers).
  s.public_header_files = [
    "ios/AviationIMAImports.h",
  ]

  # Dependencies
  s.dependency 'React-jsi'
  s.dependency 'React-callinvoker'
  s.dependency 'Aviation'
  s.dependency 'GoogleAds-IMA-iOS-SDK', '~> 3.23'

  # Add Nitrogen-generated files, NitroModules dependency, and C++20 settings
  load 'nitrogen/generated/ios/AviationIMA+autolinking.rb'
  add_nitrogen_files(s)

  install_modules_dependencies(s)
end
