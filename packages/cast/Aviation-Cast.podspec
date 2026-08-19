require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "Aviation-Cast"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = "https://github.com/adsellor/react-native-aviation"
  s.license      = "MIT"
  s.authors      = "adsellor"

  s.platforms    = { :ios => min_ios_version_supported }
  s.source       = { :git => "https://github.com/adsellor/react-native-aviation.git", :tag => "v#{s.version}" }

  # Override the module name so it matches what Nitrogen expects.
  # CocoaPods would default to "Aviation_Cast" (hyphen -> underscore),
  # but Nitrogen generated code expects "AviationCast".
  s.module_name  = "AviationCast"

  s.source_files = [
    "ios/**/*.{swift}",
    "ios/**/*.{h,m,mm}",
  ]

  # Dependencies
  s.dependency 'React-jsi'
  s.dependency 'React-callinvoker'
  # Import AviationEngineRegistry from the Aviation pod into this module's
  # umbrella header, so Swift can bind to an engine without `import Aviation`.
  s.public_header_files = [
    "ios/AviationCastImports.h",
  ]

  s.dependency 'Aviation'
  s.dependency 'google-cast-sdk', '~> 4.8'

  # Add Nitrogen-generated files, NitroModules dependency, and C++20 settings
  load 'nitrogen/generated/ios/AviationCast+autolinking.rb'
  add_nitrogen_files(s)

  install_modules_dependencies(s)
end
