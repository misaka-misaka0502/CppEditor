// main.cpp — CppEditor 示例文件
#include <algorithm>
#include <iostream>
#include <string>
#include <utility>
#include <vector>

// 一个简单的 RAII 示例
class Greeter {
public:
    explicit Greeter(std::string name) : name_(std::move(name)) {}

    void greet() const {
        std::cout << "Hello, " << name_ << "!" << std::endl;
    }

private:
    std::string name_;
};

template <typename T>
T max_value(T a, T b) {
    return a > b ? a : b;
}

int main() {
    std::vector<int> nums = {3, 1, 4, 1, 5, 9, 2, 6};
    std::sort(nums.begin(), nums.end());

    for (int n : nums) {
        std::cout << n << ' ';
    }
    std::cout << '\n';

    Greeter greeter("C++");
    greeter.greet();
    return 0;
}
